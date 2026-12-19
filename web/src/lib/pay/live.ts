"use client";

import { erc20Abi, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import { formatUnits, getAbiItem, getAddress, hexToBigInt, type Address, type Log, type PublicClient } from "viem";
import { useAccount, usePublicClient, useReadContract } from "wagmi";
import { useNetwork } from "@/lib/network";

/**
 * Aevum produces ~1s blocks (measured: 100 blocks in 101s), so a fixed
 * 5,000-block window only covers ~83 minutes of history. Instead the feed
 * scans backwards in 1,000-block chunks — the largest range one eth_getLogs
 * call may span — and stops as soon as it has enough rows. An active wallet
 * is usually covered by the first chunk or two; the cap bounds the worst
 * case (a brand-new wallet) to ~100 chunks ≈ 28 hours of chain history.
 */
export const LIVE_SCAN_BLOCKS = 100_000n;
const CHUNK = 1_000n;

/** Keep the RPC polite: at most a dozen rows (and therefore a dozen block reads). */
const MAX_TRANSFERS = 12;

type TransferLog = Log & { args?: { from?: Address; to?: Address; value?: bigint } };

/**
 * `from`/`to`/`value` for one Transfer log. Viem parses args when the log is
 * requested with an `event` item, but not with `abi` + `eventName` (verified
 * on viem 2.57.12 against the live RPC: the latter neither filters nor
 * parses). Decode topics/data directly when args are absent so a parsing
 * change can never silently flip every row to "incoming".
 */
function decodeTransfer(log: TransferLog): { from: Address; to: Address; value: bigint } {
  if (log.args?.from && log.args?.to && log.args?.value !== undefined) {
    return { from: log.args.from, to: log.args.to, value: log.args.value };
  }
  const from = getAddress(`0x${log.topics[1]!.slice(26)}`);
  const to = getAddress(`0x${log.topics[2]!.slice(26)}`);
  return { from, to, value: hexToBigInt(log.data as `0x${string}`) };
}

export interface LiveTransfer {
  /** `chain-<tx hash>-<log index>`: stable across renders. */
  id: string;
  direction: "in" | "out";
  peer: Address;
  /** Human units (tUSD8 is 6 decimals). */
  amount: number;
  /** Unix seconds of the block that included the transfer. */
  timestamp: number;
  hash: string;
}

export interface LiveWallet {
  /** Connected wallet is on the app's chain and a real tUSD8 exists there. */
  active: boolean;
  transfers: LiveTransfer[];
  balance?: number;
  isLoading: boolean;
  /** True once the transfer scan has succeeded at least once for this wallet. */
  ready: boolean;
  /** True when the transfer scan failed; `transfers` is not trustworthy then. */
  failed: boolean;
  /** Re-run the transfer scan (used by the activity error state). */
  refetchTransfers: () => void;
}

/**
 * Reads the connected wallet's tUSD8 transfers and balance straight from Aevum.
 * Returns `active: false` when there is nothing real to read (no wallet, wrong
 * chain, or a local chain where the token address is unknown), so the UI can
 * render its connect / switch / empty state instead of any demo data.
 */
export function useLiveWallet(): LiveWallet {
  const { net } = useNetwork();
  const appChain = net.chain;
  const client = usePublicClient({ chainId: appChain.id }) as PublicClient | undefined;
  const { address, chainId } = useAccount();
  const token = net.key === "local" ? undefined : TUSD8_ADDRESS;
  const active = Boolean(client && address && token && chainId === appChain.id);

  const balanceRead = useReadContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: appChain.id,
    query: { enabled: active, refetchInterval: 30_000 },
  });

  const transfers = useQuery({
    queryKey: ["pay-transfers", appChain.id, token, address],
    enabled: active,
    // A full backwards scan is the expensive case, so it is not re-run on an
    // interval or tab focus. Sending invalidates it explicitly (store.send).
    staleTime: 120_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const me = address!;
      const myLower = me.toLowerCase();
      const head = await client!.getBlockNumber();
      const headBlock = await client!.getBlock({ blockNumber: head });
      const floor = head > LIVE_SCAN_BLOCKS ? head - LIVE_SCAN_BLOCKS + 1n : 0n;

      type LogEntry = TransferLog;
      const byKey = new Map<string, LogEntry>();
      const event = getAbiItem({ abi: erc20Abi, name: "Transfer" });

      // Backwards from the head in batches of four chunks (both directions per
      // chunk). Stop as soon as MAX_TRANSFERS unique logs are held — active
      // wallets exit after the first batch instead of scanning the whole cap;
      // batching keeps the sparse-wallet worst case to ~25 round trips.
      const ranges: { start: bigint; end: bigint }[] = [];
      for (let end = head; end >= floor; end -= CHUNK) {
        const start = end - CHUNK + 1n < floor ? floor : end - CHUNK + 1n;
        ranges.push({ start, end });
        if (start === floor) break;
      }
      for (let i = 0; i < ranges.length && byKey.size < MAX_TRANSFERS; i += 4) {
        const batch = ranges.slice(i, i + 4);
        const results = await Promise.all(
          batch.flatMap(({ start, end }) => [
            client!.getLogs({ address: token!, event, args: { from: me }, fromBlock: start, toBlock: end }),
            client!.getLogs({ address: token!, event, args: { to: me }, fromBlock: start, toBlock: end }),
          ]),
        );
        // A self-transfer appears in both queries; tx hash + log index is unique.
        for (const logs of results) {
          for (const log of logs) byKey.set(`${log.transactionHash}:${log.logIndex}`, log as TransferLog);
        }
      }

      const rows = [...byKey.values()]
        .sort(
          (a, b) =>
            Number(b.blockNumber! - a.blockNumber!) || Number(b.logIndex! - a.logIndex!),
        )
        .slice(0, MAX_TRANSFERS);

      // One block read per distinct block. A failed read falls back to the
      // head block's timestamp rather than failing the whole feed (or dating
      // a payment in 1970).
      const timestamps = new Map<bigint, number>();
      const blocks = [...new Set(rows.map((log) => log.blockNumber!))];
      const settled = await Promise.allSettled(blocks.map((n) => client!.getBlock({ blockNumber: n })));
      settled.forEach((result, i) => {
        timestamps.set(blocks[i], result.status === "fulfilled" ? Number(result.value.timestamp) : Number(headBlock.timestamp));
      });

      return rows.map<LiveTransfer>((log) => {
        const { from, to, value } = decodeTransfer(log as TransferLog);
        const outgoingRow = from.toLowerCase() === myLower;
        return {
          id: `chain-${log.transactionHash}-${log.logIndex}`,
          direction: outgoingRow ? "out" : "in",
          peer: outgoingRow ? to : from,
          amount: Number(formatUnits(value, 6)),
          timestamp: timestamps.get(log.blockNumber!) ?? Number(headBlock.timestamp),
          hash: log.transactionHash!,
        };
      });
    },
  });

  return {
    active,
    transfers: active && transfers.isSuccess ? (transfers.data ?? []) : [],
    balance: balanceRead.data !== undefined ? Number(formatUnits(balanceRead.data, 6)) : undefined,
    isLoading: active && (transfers.isPending || balanceRead.isPending),
    ready: active && transfers.isSuccess,
    failed: active && transfers.isError,
    refetchTransfers: () => void transfers.refetch(),
  };
}
