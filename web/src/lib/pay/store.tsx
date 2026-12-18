"use client";

import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { formatUnits, isAddress, parseUnits } from "viem";
import { useAccount, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { erc20Abi, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { useNetwork } from "@/lib/network";
import { useLiveWallet } from "./live";
import { vaultAbi } from "./useSessions";
import { shortAddress, txnAmount } from "./format";
import type { AccountKey, Balances, Contact, Txn } from "./types";

type Theme = "dark" | "light";

interface SendArgs {
  contactId: string;
  /** The address value actually transferred to. */
  address: string;
  amount: number;
  note?: string;
}

interface SendResult {
  /** Local receipt id. */
  id: string;
  /** Set when the payment went out on chain. */
  hash?: string;
}

interface PayContextValue {
  active: AccountKey;
  setActive: (account: AccountKey) => void;
  balances: Balances;
  contacts: Contact[];
  txns: Txn[];
  contactById: (id?: string) => Contact | undefined;
  /** Adds a first-time recipient and returns its id. */
  addContact: (address: string, handle?: string) => string;
  netToday: number;
  activeBalance: number;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  /** True when balances and activity come from the connected wallet. */
  live: boolean;
  /** A wallet is connected at all (may still be on the wrong chain — see `live`). */
  connected: boolean;
  /** The live transfer scan is still running; activity is not settled yet. */
  liveLoading: boolean;
  /** The live transfer scan failed; activity rows should not be trusted as empty. */
  liveError: boolean;
  /** Re-runs the live transfer scan (activity error state). */
  retryActivity: () => void;
  /** Moves tUSD8 between Main and Savings (SessionVault deposit/withdraw) on chain. */
  move: (from: AccountKey, to: AccountKey, amount: number) => Promise<void>;
  /** Sends tUSD8 on chain. Throws when no wallet is connected — there is no demo send. */
  send: (args: SendArgs) => Promise<SendResult>;
}

const PayContext = createContext<PayContextValue | null>(null);

const CONTACTS_KEY = "aevum-pay-contacts";

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** `Today` / `Yesterday` / `Dec 7`, computed from a block timestamp. */
function dayBucket(seconds: number) {
  const date = new Date(seconds * 1000);
  const days = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

const clock = (seconds: number) =>
  new Date(seconds * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });

export function PayProvider({ children }: { children: ReactNode }) {
  const { net } = useNetwork();
  const appChain = net.chain;
  const token = net.key === "local" ? undefined : TUSD8_ADDRESS;
  const { address: wallet, chainId, isConnected } = useAccount();
  const client = usePublicClient({ chainId: appChain.id });
  const { writeContractAsync } = useWriteContract();
  const queryClient = useQueryClient();
  const walletLive = useLiveWallet();

  const [active, setActive] = useState<AccountKey>("main");
  // No seeded demo data: contacts start empty and only grow from people the
  // user actually pays (persisted below) or peers found in live transfers.
  const [contacts, setContacts] = useState<Contact[]>([]);
  const contactsLoaded = useRef(false);
  const [theme, setThemeState] = useState<Theme>("dark");

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(CONTACTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Contact[];
        if (Array.isArray(parsed)) {
          setContacts(
            parsed.filter(
              (c): c is Contact =>
                Boolean(c) && typeof c.id === "string" && typeof c.name === "string" && isAddress(c.address),
            ),
          );
        }
      }
    } catch {
      // Corrupt/blocked storage: start with no saved contacts rather than failing.
    }
    contactsLoaded.current = true;
  }, []);

  useEffect(() => {
    if (!contactsLoaded.current) return;
    try {
      window.localStorage.setItem(CONTACTS_KEY, JSON.stringify(contacts));
    } catch {
      // Storage can be blocked; contacts just won't persist.
    }
  }, [contacts]);

  // Savings is the SessionVault balance (real, on-chain), not a local bucket.
  // Undefined until the vault is configured on this network and the read lands.
  const vaultBalanceRead = useReadContract({
    address: net.vault,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: wallet ? [wallet] : undefined,
    chainId: appChain.id,
    query: {
      enabled: Boolean(net.vault && wallet && chainId === appChain.id),
      refetchInterval: 30_000,
    },
  });

  // The root layout's inline script has already resolved the theme before the
  // first paint, so the store adopts it rather than deciding again.
  useEffect(() => {
    const applied = document.documentElement.dataset.payTheme;
    if (applied === "light" || applied === "dark") setThemeState(applied);
  }, []);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    document.documentElement.dataset.payTheme = next;
    window.localStorage.setItem("aevum-pay-theme", next);
  }, []);

  // Balances are only ever the live reads. Undefined means "not loaded /
  // not available" and the UI must render that as an empty/loading state,
  // never as a number.
  const balances = useMemo<Balances>(
    () => ({
      main: walletLive.balance,
      savings: vaultBalanceRead.data !== undefined ? Number(formatUnits(vaultBalanceRead.data, 6)) : undefined,
    }),
    [walletLive.balance, vaultBalanceRead.data],
  );

  /** Recipients met on chain: enough to draw an avatar and a name. */
  const peers = useMemo<Contact[]>(() => {
    if (!walletLive.active) return [];
    const known = new Set(contacts.map((contact) => contact.address.toLowerCase()));
    const out: Contact[] = [];
    for (const transfer of walletLive.transfers) {
      const lower = transfer.peer.toLowerCase();
      if (known.has(lower)) continue;
      known.add(lower);
      out.push({
        id: `addr-${lower}`,
        name: shortAddress(transfer.peer),
        address: transfer.peer,
        hue: Number.parseInt(transfer.peer.slice(2, 6), 16) % 360,
      });
    }
    return out;
  }, [walletLive.active, walletLive.transfers, contacts]);

  const allContacts = useMemo(() => [...contacts, ...peers], [contacts, peers]);

  const contactById = useCallback((id?: string) => allContacts.find((c) => c.id === id), [allContacts]);

  // Activity is only ever the live scan. Disconnected / wrong-chain / still
  // loading all read as an empty list and the UI renders the matching
  // connect / switch / loading state — never seeded rows.
  const txns = useMemo<Txn[]>(() => {
    if (!walletLive.active || !walletLive.ready) return [];
    const vaultLower = net.vault?.toLowerCase();
    return walletLive.transfers.map((transfer) => {
      const lower = transfer.peer.toLowerCase();
      const saved = contacts.find((contact) => contact.address.toLowerCase() === lower);
      // Transfers to/from the SessionVault are Savings deposits/withdrawals.
      const kind =
        vaultLower && lower === vaultLower
          ? transfer.direction === "in"
            ? "move-in"
            : "move-out"
          : transfer.direction === "in"
            ? "receive"
            : "send";
      return {
        id: transfer.id,
        kind: kind as Txn["kind"],
        contactId: saved?.id ?? `addr-${lower}`,
        amount: transfer.amount,
        when: dayBucket(transfer.timestamp),
        time: clock(transfer.timestamp),
        status: "done" as const,
        timestamp: transfer.timestamp,
        hash: transfer.hash,
      };
    });
  }, [walletLive.active, walletLive.ready, walletLive.transfers, contacts, net.vault]);

  const addContact = useCallback((address: string, handle?: string) => {
    const id = `addr-${address.toLowerCase()}`;
    const cleanHandle = handle ? `@${handle.replace(/^@+/, "").toLowerCase()}` : undefined;
    setContacts((list) =>
      list.some((contact) => contact.id === id)
        ? list.map((contact) =>
            contact.id === id && cleanHandle && !contact.handle ? { ...contact, handle: cleanHandle } : contact,
          )
        : [
            ...list,
            {
              id,
              name: cleanHandle ?? shortAddress(address),
              address: address as Contact["address"],
              handle: cleanHandle,
              hue: Number.parseInt(address.slice(2, 6), 16) % 360,
            },
          ],
    );
    return id;
  }, []);

  const move = useCallback(
    async (from: AccountKey, to: AccountKey, amount: number) => {
      if (!(amount > 0) || from === to) throw new Error("Choose an amount greater than zero.");
      if (!wallet) throw new Error("Connect your wallet to move money.");
      if (chainId !== appChain.id) throw new Error(`Switch your wallet to ${net.label} before moving money.`);
      const vault = net.vault;
      if (!vault || !client) {
        throw new Error(`Savings (SessionVault) is not configured on ${net.label}. Set NEXT_PUBLIC_VAULT_${net.key.toUpperCase()} in web/.env.local.`);
      }
      const amt = parseUnits(amount.toFixed(2), 6);
      if (to === "savings") {
        const tokenAddr = await client.readContract({ address: vault, abi: vaultAbi, functionName: "token" });
        const allowance = await client.readContract({ address: tokenAddr, abi: erc20Abi, functionName: "allowance", args: [wallet, vault] });
        if (allowance < amt) {
          const approveHash = await writeContractAsync({ address: tokenAddr, abi: erc20Abi, functionName: "approve", args: [vault, amt], chainId: appChain.id });
          await client.waitForTransactionReceipt({ hash: approveHash });
        }
        const hash = await writeContractAsync({ address: vault, abi: vaultAbi, functionName: "deposit", args: [amt], chainId: appChain.id });
        await client.waitForTransactionReceipt({ hash });
      } else {
        const hash = await writeContractAsync({ address: vault, abi: vaultAbi, functionName: "withdraw", args: [amt], chainId: appChain.id });
        await client.waitForTransactionReceipt({ hash });
      }
      void queryClient.invalidateQueries();
    },
    [appChain.id, chainId, client, net, queryClient, wallet, writeContractAsync],
  );

  const send = useCallback(
    async ({ address, amount, note }: SendArgs): Promise<SendResult> => {
      const id = `tx-${crypto.randomUUID()}`;

      if (!isConnected || !wallet) {
        throw new Error("Connect your wallet to send tUSD8.");
      }
      if (chainId !== appChain.id) {
        throw new Error(`Switch your wallet to ${net.label} before sending.`);
      }
      if (!walletLive.active || !token || !client) {
        throw new Error(`Sending is not available on ${net.label} yet — the token address is not configured for this network.`);
      }

      // A plain ERC-20 transfer, then wait for inclusion so the receipt can
      // link to a transaction the user can verify.
      const hash = await writeContractAsync({
        address: token,
        abi: erc20Abi,
        functionName: "transfer",
        args: [address as `0x${string}`, parseUnits(amount.toFixed(2), 6)],
        chainId: appChain.id,
      });
      await client.waitForTransactionReceipt({ hash });
      void queryClient.invalidateQueries();
      return { id, hash };
    },
    [appChain.id, chainId, client, isConnected, net.label, queryClient, token, wallet, walletLive.active, writeContractAsync],
  );

  const netToday = useMemo(
    () => txns.filter((t) => t.when === "Today" && t.status === "done").reduce((sum, t) => sum + txnAmount(t), 0),
    [txns],
  );

  const value = useMemo<PayContextValue>(
    () => ({
      active,
      setActive,
      balances,
      contacts: allContacts,
      txns,
      contactById,
      addContact,
      netToday,
      activeBalance: balances[active] ?? 0,
      theme,
      setTheme,
      live: walletLive.active,
      connected: isConnected,
      liveLoading: walletLive.active && walletLive.isLoading,
      liveError: walletLive.failed,
      retryActivity: walletLive.refetchTransfers,
      move,
      send,
    }),
    [
      active,
      balances,
      allContacts,
      txns,
      contactById,
      addContact,
      netToday,
      theme,
      setTheme,
      walletLive.active,
      isConnected,
      walletLive.isLoading,
      walletLive.failed,
      walletLive.refetchTransfers,
      move,
      send,
    ],
  );

  return <PayContext.Provider value={value}>{children}</PayContext.Provider>;
}

export function usePay() {
  const ctx = useContext(PayContext);
  if (!ctx) throw new Error("usePay must be used inside <PayProvider>");
  return ctx;
}
