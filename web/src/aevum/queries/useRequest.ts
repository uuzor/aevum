"use client";

/** Asking to be paid: on-chain claimable balances, and SEP-7 links. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AssetRef } from "../stellar/account";
import { prepareContext, signAndSubmit, type SubmittedTransaction } from "../stellar/execute";
import { buildClaimClaimableBalance, buildCreateClaimableBalance, listClaimableBalances } from "../stellar/request";
import { queryKeys } from "./keys";
import type { Signer } from "./usePayments";

/** Balances waiting for this address to claim them. */
export function useClaimableBalances(address: string | null) {
  return useQuery({
    queryKey: queryKeys.claimables(address ?? "none"),
    queryFn: () => listClaimableBalances(address as string),
    enabled: address !== null,
    refetchInterval: 30_000,
  });
}

/** The payer locks funds for a claimant, optionally with a reclaim deadline. */
export function useCreateClaimableBalance(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      asset: AssetRef | null;
      amount: bigint;
      claimant: string;
      claimableUntil?: Date;
    }): Promise<SubmittedTransaction> => {
      if (signer.wallet === null || signer.address === null) throw new Error("connect a wallet first");
      const context = await prepareContext(signer.address);
      const xdr = buildCreateClaimableBalance({ ...context, ...input });
      return signAndSubmit({ xdr, wallet: signer.wallet });
    },
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.claimables(input.claimant) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
    },
  });
}

export function useClaimBalance(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (balanceId: string): Promise<SubmittedTransaction> => {
      if (signer.wallet === null || signer.address === null) throw new Error("connect a wallet first");
      const context = await prepareContext(signer.address);
      const xdr = buildClaimClaimableBalance({ ...context, balanceId });
      return signAndSubmit({ xdr, wallet: signer.wallet });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.claimables(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.history(signer.address ?? "none") });
    },
  });
}
