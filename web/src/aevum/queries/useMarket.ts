"use client";

/** The DEX: what the book looks like, and the user's own resting orders. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { buildCancelOffer, buildManageSellOffer, getOrderBook, listOffers } from "../stellar/market";
import { prepareContext, signAndSubmit, type SubmittedTransaction } from "../stellar/execute";
import type { AssetRef } from "../stellar/account";
import { queryKeys } from "./keys";
import type { Signer } from "./usePayments";

const BOOK_DEPTH = 20;

export function useOrderBook(base: AssetRef | null, counter: AssetRef | null) {
  return useQuery({
    queryKey: queryKeys.orderBook(label(base), label(counter)),
    queryFn: () => getOrderBook(base, counter, BOOK_DEPTH),
    refetchInterval: 10_000,
  });
}

export function useOffers(address: string | null) {
  return useQuery({
    queryKey: queryKeys.offers(address ?? "none"),
    queryFn: () => listOffers(address as string),
    enabled: address !== null,
    refetchInterval: 20_000,
  });
}

export function usePlaceOffer(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      selling: AssetRef | null;
      buying: AssetRef | null;
      amount: bigint;
      /** Counter per base, as displayed. A string, never a float. */
      price: string;
    }): Promise<SubmittedTransaction> => {
      if (signer.wallet === null || signer.address === null) throw new Error("connect a wallet first");
      const context = await prepareContext(signer.address);
      const xdr = buildManageSellOffer({ ...context, ...input });
      return signAndSubmit({ xdr, wallet: signer.wallet });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.offers(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: ["chain", "orderbook"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
    },
  });
}

export function useCancelOffer(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (offer: {
      selling: AssetRef | null;
      buying: AssetRef | null;
      offerId: string;
    }): Promise<SubmittedTransaction> => {
      if (signer.wallet === null || signer.address === null) throw new Error("connect a wallet first");
      const context = await prepareContext(signer.address);
      const xdr = buildCancelOffer({ ...context, ...offer });
      return signAndSubmit({ xdr, wallet: signer.wallet });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.offers(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
    },
  });
}

function label(asset: AssetRef | null): string {
  return asset === null ? "XLM" : `${asset.code}:${asset.issuer}`;
}
