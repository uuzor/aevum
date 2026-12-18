"use client";

/**
 * Provisioning and configuring the accounts a user controls.
 *
 * The sponsored path is the one that matters commercially: an agent wallet that
 * holds USDC but no XLM, with its reserve paid by the treasury.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { loadAccount } from "../stellar/account";
import { prepareContext, signAndSubmit, type SubmittedTransaction } from "../stellar/execute";
import { buildCreateAccount, buildSetOptions, buildSponsoredAccount } from "../stellar/agents";
import type { SetOptionsInput } from "../stellar/agents";
import { queryKeys } from "./keys";
import type { Signer } from "./usePayments";

export function useCreateAgentWallet(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      destination: string;
      /** Funded from the signer's XLM, or sponsored by it. */
      mode: "funded" | "sponsored";
      startingBalance?: bigint;
    }): Promise<SubmittedTransaction> => {
      if (signer.wallet === null || signer.address === null) throw new Error("connect a wallet first");

      const existing = await loadAccount(input.destination);
      if (existing.exists) throw new Error("that account already exists on this network");

      const context = await prepareContext(signer.address);
      const xdr =
        input.mode === "sponsored"
          ? buildSponsoredAccount({ ...context, destination: input.destination })
          : buildCreateAccount({
              ...context,
              destination: input.destination,
              startingBalance: input.startingBalance ?? 0n,
            });

      return signAndSubmit({ xdr, wallet: signer.wallet });
    },
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(input.destination) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
    },
  });
}

export function useUpdateAccountSettings(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (
      input: Pick<SetOptionsInput, "homeDomain" | "masterWeight" | "thresholds" | "signer">,
    ): Promise<SubmittedTransaction> => {
      if (signer.wallet === null || signer.address === null) throw new Error("connect a wallet first");
      const context = await prepareContext(signer.address);
      const xdr = buildSetOptions({ ...context, ...input });
      return signAndSubmit({ xdr, wallet: signer.wallet });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
    },
  });
}
