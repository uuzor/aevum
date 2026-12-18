"use client";

/**
 * Writes that move value: payments, conversions, trustlines.
 *
 * Every one of them preflights against real balances before the wallet is asked
 * to sign. A signature the network will reject is worse than an error message,
 * because it trains the user to approve without reading.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Horizon } from "@stellar/stellar-sdk";
import {
  assertCanSpend,
  assertDestinationCanReceive,
  loadAccount,
  type AssetRef,
} from "../stellar/account";
import { prepareContext, signAndSubmit, type SubmittedTransaction } from "../stellar/execute";
import { currentNetwork, networkConfig } from "../network";
import { buildPayment, buildTrustlineChange } from "../stellar/payments";
import { toAsset } from "../stellar/build";
import { buildSwapTransaction, quoteSwap, type SwapQuote } from "../stellar/swap";
import { server } from "../stellar/horizon";
import type { WalletAdapter } from "../stellar/wallet";
import { queryKeys } from "./keys";

export interface Signer {
  wallet: WalletAdapter | null;
  address: string | null;
}

function requireSigner(signer: Signer): { wallet: WalletAdapter; address: string } {
  if (signer.wallet === null || signer.address === null) throw new Error("connect a wallet first");
  return { wallet: signer.wallet, address: signer.address };
}

export function useSendPayment(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      destination: string;
      asset: AssetRef | null;
      amount: bigint;
      memo?: string;
    }): Promise<SubmittedTransaction> => {
      const { wallet, address } = requireSigner(signer);

      const [source, destination, context] = await Promise.all([
        loadAccount(address),
        loadAccount(input.destination),
        prepareContext(address, { memo: input.memo }),
      ]);
      assertDestinationCanReceive(destination, input.asset);
      assertCanSpend(source, { asset: input.asset, amount: input.amount, fee: context.fee ?? 0n });

      const xdr = buildPayment({
        ...context,
        destination: input.destination,
        asset: input.asset,
        amount: input.amount,
      });
      return signAndSubmit({ xdr, wallet });
    },
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.history(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(input.destination) });
    },
  });
}

/** Opens the trustline an account needs before it can hold USDC at all. */
export function useAddTrustline(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: { asset: AssetRef; limit?: bigint }): Promise<SubmittedTransaction> => {
      const { wallet, address } = requireSigner(signer);
      const context = await prepareContext(address);
      const xdr = buildTrustlineChange({ ...context, asset: input.asset, limit: input.limit });
      return signAndSubmit({ xdr, wallet });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
    },
  });
}

export function useSwapQuote(input: {
  send: AssetRef | null;
  receive: AssetRef | null;
  sendAmount: string;
  slippageBps?: number;
  enabled?: boolean;
}) {
  return useQuery<SwapQuote>({
    queryKey: ["chain", currentNetwork(), "swap-quote", input.send, input.receive, input.sendAmount, input.slippageBps ?? 100],
    queryFn: () =>
      quoteSwap(server(), {
        send: toAsset(input.send),
        receive: toAsset(input.receive),
        sendAmount: input.sendAmount,
        ...(input.slippageBps === undefined ? {} : { slippageBps: input.slippageBps }),
      }),
    enabled: (input.enabled ?? true) && input.sendAmount !== "" && Number(input.sendAmount) > 0,
    // A DEX quote is only good for a moment.
    staleTime: 5_000,
  });
}

/** Executes an already-quoted swap. The user signs the exact envelope quoted. */
export function useExecuteSwap(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (quote: SwapQuote): Promise<SubmittedTransaction> => {
      const { wallet, address } = requireSigner(signer);
      const context = await prepareContext(address);
      const xdr = buildSwapTransaction({
        account: context.account as unknown as Horizon.AccountResponse,
        destination: address,
        quote,
        networkPassphrase: networkConfig().networkPassphrase,
        ...(context.fee === undefined ? {} : { fee: context.fee.toString() }),
      });
      return signAndSubmit({ xdr, wallet });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.history(signer.address ?? "none") });
    },
  });
}
