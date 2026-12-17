"use client";

import { erc20Abi } from "@aevum-kit/aevum";
import { useMemo, useState } from "react";
import { formatUnits, isAddress, parseUnits, type Address } from "viem";
import { useAccount, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { explain } from "@/lib/errors";
import { useHandleLookup } from "@/lib/pay/useHandleLookup";
import { vaultAbi } from "@/lib/pay/useSessions";
import { shortAddress } from "@/lib/pay/format";
import { Sheet } from "./Sheet";

const EXPIRIES = [
  { label: "1 hour", seconds: 3600 },
  { label: "1 day", seconds: 86_400 },
  { label: "7 days", seconds: 604_800 },
  { label: "30 days", seconds: 2_592_000 },
] as const;

const num = (raw: string) => {
  const value = Number.parseFloat(raw.replace(/,/g, ""));
  return Number.isFinite(value) && value > 0 ? value : NaN;
};

/** Owner-signed session creation: approve → deposit → create → (optional) allowlist. */
export function CreateSessionSheet({
  open,
  onClose,
  vault,
  chainId,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  vault?: Address;
  chainId: number;
  onCreated: () => void;
}) {
  const { address } = useAccount();
  const client = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();

  const [agentRaw, setAgentRaw] = useState("");
  const [recipientRaw, setRecipientRaw] = useState("");
  const [depositRaw, setDepositRaw] = useState("");
  const [perPayRaw, setPerPayRaw] = useState("");
  const [dailyRaw, setDailyRaw] = useState("");
  const [totalRaw, setTotalRaw] = useState("");
  const [expiryIdx, setExpiryIdx] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const agentLookup = useHandleLookup(agentRaw.trim().startsWith("@") || !isAddress(agentRaw.trim()) ? agentRaw : "");
  const recipientLookup = useHandleLookup(recipientRaw);

  const agentAddress: Address | undefined = isAddress(agentRaw.trim())
    ? (agentRaw.trim() as Address)
    : agentLookup.state === "found"
      ? agentLookup.address
      : undefined;
  const recipientAddress: Address | undefined = !recipientRaw.trim()
    ? undefined
    : isAddress(recipientRaw.trim())
      ? (recipientRaw.trim() as Address)
      : recipientLookup.state === "found"
        ? recipientLookup.address
        : undefined;

  const tokenRead = useReadContract({
    address: vault,
    abi: vaultAbi,
    functionName: "token",
    chainId,
    query: { enabled: Boolean(vault && open) },
  });
  const balanceRead = useReadContract({
    address: vault,
    abi: vaultAbi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId,
    query: { enabled: Boolean(vault && address && open) },
  });

  const deposit = num(depositRaw);
  const perPay = num(perPayRaw);
  const daily = num(dailyRaw);
  const total = totalRaw.trim() ? num(totalRaw) : deposit;
  const existing = balanceRead.data !== undefined ? Number(formatUnits(balanceRead.data, 6)) : 0;

  const valid = useMemo(() => {
    if (!vault || !agentAddress || !address) return false;
    if (!Number.isFinite(deposit) || !Number.isFinite(perPay) || !Number.isFinite(daily) || !Number.isFinite(total)) return false;
    if (daily < perPay || total < perPay) return false;
    if (total > existing + deposit) return false;
    if (recipientRaw.trim() && !recipientAddress) return false;
    return true;
  }, [vault, agentAddress, address, deposit, perPay, daily, total, existing, recipientRaw, recipientAddress]);

  const create = async () => {
    if (!valid || !agentAddress || !vault || !tokenRead.data || !address || !client) return;
    setError(null);
    try {
      const token = tokenRead.data;
      const depositAmt = parseUnits(depositRaw, 6);
      const send = async (label: string, promise: Promise<`0x${string}`>) => {
        setBusy(label);
        const hash = await promise;
        await client.waitForTransactionReceipt({ hash });
      };

      const allowance = await client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "allowance",
        args: [address, vault],
      });
      if (allowance < depositAmt) {
        await send("Approving…", writeContractAsync({ address: token, abi: erc20Abi, functionName: "approve", args: [vault, depositAmt], chainId }));
      }
      await send("Depositing…", writeContractAsync({ address: vault, abi: vaultAbi, functionName: "deposit", args: [depositAmt], chainId }));

      const expiresAt = BigInt(Math.floor(Date.now() / 1000) + EXPIRIES[expiryIdx].seconds);
      await send(
        "Creating session…",
        writeContractAsync({
          address: vault,
          abi: vaultAbi,
          functionName: "createSession",
          args: [agentAddress, parseUnits(perPayRaw, 6), parseUnits(dailyRaw, 6), parseUnits(totalRaw.trim() || depositRaw, 6), expiresAt, !recipientAddress],
          chainId,
        }),
      );

      if (recipientAddress) {
        const count = await client.readContract({ address: vault, abi: vaultAbi, functionName: "sessionCount" });
        await send(
          "Allowing recipient…",
          writeContractAsync({ address: vault, abi: vaultAbi, functionName: "setRecipient", args: [count, recipientAddress, true], chainId }),
        );
      }

      onCreated();
      onClose();
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(null);
    }
  };

  const hint = (raw: string, lookup: ReturnType<typeof useHandleLookup>, resolved?: Address) => {
    if (!raw.trim()) return undefined;
    if (resolved && isAddress(raw.trim())) return `Direct address ${shortAddress(resolved)}`;
    if (lookup.state === "found" && lookup.address) return `@${lookup.name} → ${shortAddress(lookup.address)}`;
    if (lookup.state === "checking") return "Looking up…";
    if (lookup.state === "missing") return "No wallet at that handle or address yet";
    if (lookup.state === "invalid") return "Type a wallet address or a handle like @ada";
    return undefined;
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="New agent session"
      sub="The agent can spend only inside these caps, only until expiry. You can pause or revoke anytime."
    >
      <div className="pay-field">
        <label className="pay-eyebrow" htmlFor="agent">
          Agent wallet or @handle
        </label>
        <input id="agent" className="pay-input" value={agentRaw} onChange={(e) => setAgentRaw(e.target.value)} placeholder="@myagent or 0x…" autoCapitalize="none" />
        {hint(agentRaw, agentLookup, agentAddress) && <div className="pay-hint">{hint(agentRaw, agentLookup, agentAddress)}</div>}
      </div>

      <div className="pay-field" style={{ marginTop: 14 }}>
        <label className="pay-eyebrow" htmlFor="deposit">
          Deposit into vault (tUSD8)
        </label>
        <input id="deposit" className="pay-input" inputMode="decimal" value={depositRaw} onChange={(e) => setDepositRaw(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="10.00" />
        {balanceRead.data !== undefined && (
          <div className="pay-hint">Already in your vault: {formatUnits(balanceRead.data, 6)} tUSD8</div>
        )}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginTop: 14 }}>
        <div className="pay-field">
          <label className="pay-eyebrow" htmlFor="perpay">Per payment max</label>
          <input id="perpay" className="pay-input" inputMode="decimal" value={perPayRaw} onChange={(e) => setPerPayRaw(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="0.50" />
        </div>
        <div className="pay-field">
          <label className="pay-eyebrow" htmlFor="daily">Per day max</label>
          <input id="daily" className="pay-input" inputMode="decimal" value={dailyRaw} onChange={(e) => setDailyRaw(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="2.00" />
        </div>
        <div className="pay-field">
          <label className="pay-eyebrow" htmlFor="total">Lifetime max</label>
          <input id="total" className="pay-input" inputMode="decimal" value={totalRaw} onChange={(e) => setTotalRaw(e.target.value.replace(/[^0-9.]/g, ""))} placeholder="Deposit" />
        </div>
      </div>

      <div className="pay-field" style={{ marginTop: 14 }}>
        <span className="pay-eyebrow">Expires after</span>
        <div className="pay-quick" style={{ marginTop: 8 }}>
          {EXPIRIES.map((option, i) => (
            <button key={option.label} type="button" aria-pressed={expiryIdx === i} onClick={() => setExpiryIdx(i)}>
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="pay-field" style={{ marginTop: 14 }}>
        <label className="pay-eyebrow" htmlFor="recipient">
          Only allow this recipient · optional
        </label>
        <input id="recipient" className="pay-input" value={recipientRaw} onChange={(e) => setRecipientRaw(e.target.value)} placeholder="Any recipient if left blank" autoCapitalize="none" />
        {hint(recipientRaw, recipientLookup, recipientAddress) && <div className="pay-hint">{hint(recipientRaw, recipientLookup, recipientAddress)}</div>}
      </div>

      <button type="button" className="pay-btn blue wide" style={{ marginTop: 20 }} disabled={!valid || Boolean(busy)} onClick={() => void create()}>
        {busy ?? "Create session"}
      </button>
      {error && (
        <p style={{ marginTop: 12, textAlign: "center", fontSize: 12.5, color: "var(--pay-down)" }} role="alert">
          {error}
        </p>
      )}
    </Sheet>
  );
}
