"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { newIdempotencyKey } from "../api/client";
import type { RampOrderView, SellQuoteView } from "../api/types";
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
export function usePayRampOrder(wallet: WalletAdapter | null) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: { quote: SellQuoteView; horizonUrl: string }) => {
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
