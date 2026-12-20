"use client";

/**
 * Reads from the chain. All keyed by address, so switching wallets never shows
 * the previous account's balance — the most expensive bug class in a wallet app.
 */
import { useInfiniteQuery, useQueries, useQuery } from "@tanstack/react-query";
import { loadAccount, type AccountState } from "../stellar/account";
import { getFeeStats, getLatestLedger } from "../stellar/fees";
import { server } from "../stellar/horizon";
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

/**
 * The same read as `useAccount`, for a list. A batch screen needs one row's
 * state per recipient, and hooks cannot be called in a loop.
 */
export function useAccounts(addresses: (string | null)[]) {
  const wanted = addresses.filter((address): address is string => address !== null);
  return useQueries({
    queries: wanted.map((address) => ({
      queryKey: queryKeys.account(address),
      queryFn: () => loadAccount(address),
      enabled: true,
      refetchInterval: 15_000,
    })),
    combine: (results) => ({
      byAddress: new Map(wanted.map((address, index) => [address, results[index]?.data ?? null])),
      isPending: results.some((result) => result.isPending),
    }),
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

export interface AssetHit {
  code: string;
  issuer: string;
  accounts: number;
}

/**
 * Every issuer using a code, straight from Horizon. The network has no registry
 * to search by name, so the code is the only free-text key it has — which is
 * also why a result list needs the issuer shown next to it.
 */
export function useAssetSearch(term: string) {
  const code = term.trim().toUpperCase();
  return useQuery<AssetHit[]>({
    queryKey: queryKeys.assets(code),
    queryFn: async () => {
      const page = await server().assets().forCode(code).limit(25).call();
      return page.records.map((record) => ({
        code: record.asset_code,
        issuer: record.asset_issuer,
        accounts: record.accounts.authorized,
      }));
    },
    enabled: /^[A-Z0-9]{1,12}$/.test(code),
    staleTime: 60_000,
  });
}
