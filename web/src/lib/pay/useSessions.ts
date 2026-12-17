"use client";

import { getLogsChunked } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { formatUnits, getAbiItem, parseAbi, type Address, type PublicClient } from "viem";
import { useAccount, usePublicClient, useReadContract, useReadContracts } from "wagmi";
import { useNetwork } from "@/lib/network";

export const vaultAbi = parseAbi([
  "function token() view returns (address)",
  "function sessionCount() view returns (uint256)",
  "function sessionOf(uint256 sessionId) view returns ((address owner, address agent, uint256 perPaymentCap, uint256 dailyCap, uint256 totalCap, uint256 spentToday, uint256 spentTotal, uint256 day, uint256 expiresAt, bool allowAnyRecipient, bool active, bool paused))",
  "function remainingToday(uint256 sessionId) view returns (uint256)",
  "function remainingTotal(uint256 sessionId) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "function deposit(uint256 amount)",
  "function withdraw(uint256 amount)",
  "function createSession(address agent, uint256 perPaymentCap, uint256 dailyCap, uint256 totalCap, uint256 expiresAt, bool allowAnyRecipient) returns (uint256)",
  "function setRecipient(uint256 sessionId, address recipient, bool allowed)",
  "function pauseSession(uint256 sessionId, bool paused)",
  "function revokeSession(uint256 sessionId)",
  "event Drawn(uint256 indexed sessionId, address indexed agent, address indexed recipient, uint256 amount, string memo)",
  "event Deposited(address indexed owner, uint256 amount)",
]);

export interface SessionInfo {
  id: bigint;
  agent: Address;
  agentName?: string;
  perPaymentCap: number;
  dailyCap: number;
  totalCap: number;
  spentTotal: number;
  expiresAt: number;
  allowAnyRecipient: boolean;
  active: boolean;
  paused: boolean;
  remainingToday: number;
  remainingTotal: number;
  status: "active" | "paused" | "revoked" | "expired";
}

export interface AgentSpend {
  sessionId: bigint;
  recipient: Address;
  amount: number;
  memo: string;
  hash: string;
  timestamp: number;
}

const units = (v: bigint) => Number(formatUnits(v, 6));

/** Read a named tuple field whether viem returned an object or an array. */
function field<T>(s: unknown, name: string, idx: number): T {
  const rec = s as Record<string, unknown> & readonly unknown[];
  return (rec[name] ?? rec[idx]) as T;
}

/**
 * The connected wallet's SessionVault sessions, with live remaining caps.
 * Reads sessionCount → sessionOf(1..count) → remainingToday/remainingTotal,
 * filtered to sessions owned by the connected wallet. Refetch is exposed so
 * pause/revoke/create actions can refresh immediately.
 */
export function useSessions() {
  const { net } = useNetwork();
  const { address } = useAccount();
  const vault = net.vault;

  const count = useReadContract({
    address: vault,
    abi: vaultAbi,
    functionName: "sessionCount",
    chainId: net.chain.id,
    query: { enabled: Boolean(vault), refetchInterval: 30_000 },
  });

  const total = count.data ?? 0n;
  const ids = Array.from({ length: Number(total) }, (_, i) => BigInt(i + 1));

  const sessionsRead = useReadContracts({
    contracts: ids.map((id) => ({
      address: vault!,
      abi: vaultAbi,
      functionName: "sessionOf" as const,
      args: [id] as const,
      chainId: net.chain.id,
    })),
    query: { enabled: Boolean(vault && ids.length > 0 && address) },
  });

  const mine = (sessionsRead.data ?? []).flatMap((entry, i) => {
    if (entry.status !== "success" || !entry.result) return [];
    const raw = entry.result as unknown;
    const owner = field<Address>(raw, "owner", 0);
    if (!address || owner.toLowerCase() !== address.toLowerCase()) return [];
    return [
      {
        id: ids[i],
        agent: field<Address>(raw, "agent", 1),
        perPaymentCap: units(field<bigint>(raw, "perPaymentCap", 2)),
        dailyCap: units(field<bigint>(raw, "dailyCap", 3)),
        totalCap: units(field<bigint>(raw, "totalCap", 4)),
        spentTotal: units(field<bigint>(raw, "spentTotal", 6)),
        expiresAt: Number(field<bigint>(raw, "expiresAt", 8)),
        allowAnyRecipient: field<boolean>(raw, "allowAnyRecipient", 9),
        active: field<boolean>(raw, "active", 10),
        paused: field<boolean>(raw, "paused", 11),
      },
    ];
  });

  const remainingRead = useReadContracts({
    contracts: mine.flatMap((s) => [
      { address: vault!, abi: vaultAbi, functionName: "remainingToday" as const, args: [s.id] as const, chainId: net.chain.id },
      { address: vault!, abi: vaultAbi, functionName: "remainingTotal" as const, args: [s.id] as const, chainId: net.chain.id },
    ]),
    query: { enabled: Boolean(vault && mine.length > 0) },
  });

  const nowSec = Math.floor(Date.now() / 1000);
  const sessions: SessionInfo[] = mine.map((s, i) => {
    const today = remainingRead.data?.[i * 2];
    const totalLeft = remainingRead.data?.[i * 2 + 1];
    const status: SessionInfo["status"] = !s.active
      ? "revoked"
      : nowSec >= s.expiresAt
        ? "expired"
        : s.paused
          ? "paused"
          : "active";
    return {
      ...s,
      remainingToday: today?.status === "success" ? units(today.result as bigint) : s.dailyCap,
      remainingTotal: totalLeft?.status === "success" ? units(totalLeft.result as bigint) : s.totalCap,
      status,
    };
  });

  return {
    configured: Boolean(vault),
    sessions,
    isLoading: Boolean(vault && address && (count.isPending || sessionsRead.isPending)),
    refetch: () => {
      void count.refetch();
      void sessionsRead.refetch();
      void remainingRead.refetch();
    },
  };
}

/** Recent agent spends (`Drawn` events) for the given sessions, newest first. */
export function useAgentSpend(sessionIds: bigint[]) {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id }) as PublicClient | undefined;
  const vault = net.vault;
  const key = sessionIds.join(",");

  const query = useQuery({
    queryKey: ["vault-drawn", net.chain.id, vault, key],
    enabled: Boolean(client && vault && sessionIds.length > 0),
    staleTime: 60_000,
    queryFn: async () => {
      const head = await client!.getBlockNumber();
      const fromBlock = head > 20_000n ? head - 20_000n + 1n : 0n;
      const logs = await getLogsChunked(client!, {
        address: vault!,
        event: getAbiItem({ abi: vaultAbi, name: "Drawn" }),
        fromBlock,
        toBlock: head,
      });
      const wanted = new Set(sessionIds.map((id) => id.toString()));
      const rows = logs
        .filter((log) => wanted.has((log.args.sessionId ?? 0n).toString()))
        .sort(
          (a, b) =>
            Number((b.blockNumber ?? 0n) - (a.blockNumber ?? 0n)) ||
            Number((b.logIndex ?? 0) - (a.logIndex ?? 0)),
        )
        .slice(0, 12);

      const timestamps = new Map<bigint, number>();
      const blocks = [...new Set(rows.map((log) => log.blockNumber!))];
      const headBlock = await client!.getBlock({ blockNumber: head });
      const settled = await Promise.allSettled(blocks.map((n) => client!.getBlock({ blockNumber: n })));
      settled.forEach((r, i) =>
        timestamps.set(blocks[i], r.status === "fulfilled" ? Number(r.value.timestamp) : Number(headBlock.timestamp)),
      );

      return rows.map<AgentSpend>((log) => ({
        sessionId: log.args.sessionId ?? 0n,
        recipient: log.args.recipient!,
        amount: units(log.args.amount ?? 0n),
        memo: log.args.memo ?? "",
        hash: log.transactionHash!,
        timestamp: timestamps.get(log.blockNumber!) ?? Number(headBlock.timestamp),
      }));
    },
  });

  return { spends: query.data ?? [], isLoading: query.isPending && Boolean(vault) };
}
