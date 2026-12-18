"use client";

/**
 * Reads from the chain. All keyed by address, so switching wallets never shows
 * the previous account's balance — the most expensive bug class in a wallet app.
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { loadAccount, type AccountState } from "../stellar/account";
import { getFeeStats, getLatestLedger } from "../stellar/fees";
import { listPayments, type HistoryPage } from "../stellar/history";
import { queryKeys } from "./keys";

const HISTORY_PAGE = 20;

export function useAccount(address: string | null) {
  return useQuery<AccountState>({
    queryKey: queryKeys.account(address ?? "none"),
    queryFn: () => loadAccount(address as string),
    enabled: address !== null,
    // Balances change without us: another device, an incoming payment, a ramp
    // deposit landing. Polling beats a stale number the user acts on.
    refetchInterval: 15_000,
  });
}

export function usePaymentHistory(address: string | null) {
  return useInfiniteQuery({
    queryKey: queryKeys.history(address ?? "none"),
    queryFn: ({ pageParam }) => listPayments(address as string, { cursor: pageParam, limit: HISTORY_PAGE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last: HistoryPage) => last.nextCursor ?? undefined,
    enabled: address !== null,
    refetchInterval: 30_000,
  });
}

export function useFeeStats() {
  return useQuery({
    queryKey: queryKeys.fees,
    queryFn: getFeeStats,
    refetchInterval: 30_000,
  });
}

export function useLatestLedger() {
  return useQuery({
    queryKey: queryKeys.ledger,
    queryFn: getLatestLedger,
    refetchInterval: 15_000,
  });
}
