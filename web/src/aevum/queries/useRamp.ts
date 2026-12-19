"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { newIdempotencyKey } from "../api/client";
import type { RampOrderView, SellQuoteView } from "../api/types";
import type { SavePayoutAccountInput } from "../api/endpoints";
import { signAndSubmit } from "../stellar/execute";
import type { WalletAdapter } from "../stellar/wallet";
import { queryKeys } from "./keys";
import { useSession } from "./useSession";

const PAGE_SIZE = 20;
/** The vendor moves in seconds, not blocks; this is fast enough to feel live. */
const ORDER_POLL_MS = 3_000;

/** The activity feed. Cursors are opaque: hand `nextCursor` straight back. */
export function useRampOrders(direction?: "on" | "off") {
  const session = useSession();

  return useInfiniteQuery({
    queryKey: queryKeys.rampOrders(direction),
    queryFn: ({ pageParam }) => api.ramp.orders({ cursor: pageParam, direction, limit: PAGE_SIZE }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: session !== null,
  });
}

/**
 * One order, polled until it is terminal. The poll stops on its own because the
 * API reports `terminal`; guessing from a status number would keep a finished
 * order refreshing forever.
 */
export function useRampOrder(id: string | null) {
  return useQuery({
    queryKey: queryKeys.rampOrder(id ?? "none"),
    queryFn: () => api.ramp.order(id as string),
    enabled: id !== null,
    refetchInterval: (query) => (query.state.data?.terminal === true ? false : ORDER_POLL_MS),
  });
}

export function useSellQuote() {
  return useMutation({
    mutationFn: (input: Parameters<typeof api.ramp.sellQuote>[0]) => api.ramp.sellQuote(input),
  });
}

/**
 * Quote → order → sign → submit → verify, in one call.
 *
 * The idempotency key is generated once per attempt and reused if the caller
 * retries, so a double click cannot buy twice. Verification is what tells the
 * vendor about the hash; submitting without it leaves the order at
 * `awaiting_deposit` even though the money moved.
 */
/** The saved accounts behind "send to my bank"; empty until the user saves one. */
export function usePayoutAccounts() {
  const session = useSession();

  return useQuery({
    queryKey: queryKeys.payoutAccounts,
    queryFn: () => api.ramp.payoutAccounts(),
    enabled: session !== null,
  });
}

export function useSavePayoutAccount() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: SavePayoutAccountInput) => api.ramp.savePayoutAccount(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.payoutAccounts });
    },
  });
}

export function useDeletePayoutAccount() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => api.ramp.removePayoutAccount(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.payoutAccounts });
    },
  });
}

export function useSetDefaultPayoutAccount() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => api.ramp.setDefaultPayoutAccount(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.payoutAccounts });
    },
  });
}

/**
 * A merchant QR is quoted by Gaian, not by the DEX: the vendor knows the local
 * amount and returns the USDC it settles for. The quote expires in 120 seconds,
 * so the screen counts down rather than showing a number that may be stale.
 */
export function useOnRampQuote() {
  return useMutation({
    mutationFn: (input: { qrString: string; amount?: number }) => api.ramp.onRampQuote(input),
  });
}

export function usePayRampOrder(wallet: WalletAdapter | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: { quote: { quoteId: string }; horizonUrl: string }) => {
      if (wallet === null) throw new Error("connect a wallet first");
      const key = newIdempotencyKey();
      const { order } = await api.ramp.placeOrder(input.quote.quoteId, key);
      const submitted = await signAndSubmit({
        xdr: order.encodedTransaction,
        wallet,
        horizonUrl: input.horizonUrl,
      });
      const verification = await api.ramp.verifyPayment(order.id, submitted.hash);
      return { order: verification.order, submitted, verification };
    },
    onSuccess: (result) => {
      queryClient.setQueryData(queryKeys.rampOrder(result.order.id), result.order);
      void queryClient.invalidateQueries({ queryKey: queryKeys.rampOrders() });
    },
  });
}

export function useCreateRampUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.ramp.ensureUser(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.rampUser });
    },
  });
}

export type { RampOrderView };
