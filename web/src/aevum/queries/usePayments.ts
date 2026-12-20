"use client";

/**
 * Writes that move value: payments, conversions, trustlines.
 *
 * Every one of them preflights against real balances before the wallet is asked
 * to sign. A signature the network will reject is worse than an error message,
 * because it trains the user to approve without reading.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { parseAmount } from "../money";
import { type AssetRef } from "../stellar/account";
import { prepareContext, signAndSubmit, type SubmittedTransaction } from "../stellar/execute";
import { currentNetwork } from "../network";
import { buildTrustlineChange } from "../stellar/payments";
import { submitTransfer, type TransferResult } from "../stellar/transfer";
import { submitBatchTransfer, type BatchRecipient, type BatchTransferResult } from "../stellar/batch";
import { quoteRoute, submitRoute, type RouteQuote, type SwapEngine } from "../stellar/route";
import { type SwapResult } from "../stellar/swap";
import type { WalletAdapter } from "../stellar/wallet";
import { queryKeys } from "./keys";

export interface Signer {
  wallet: WalletAdapter | null;
  address: string | null;
}

function requireSigner(signer: Signer): { wallet: WalletAdapter; address: string } {
  // An address with no wallet is a device that cannot sign for it, which is a
  // different problem from being signed out and deserves its own sentence.
  if (signer.wallet === null && signer.address !== null) {
    throw new Error("this browser holds no key for this wallet — verify this device before signing");
  }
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
    }): Promise<TransferResult> => {
      const { wallet, address } = requireSigner(signer);
      return submitTransfer({ ...input, from: address, wallet });
    },
    onSuccess: (_result, input) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.history(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(input.destination) });
    },
  });
}

/** The same transfer, repeated into one transaction. */
export function useSendBatch(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      asset: AssetRef | null;
      recipients: BatchRecipient[];
      memo?: string;
    }): Promise<BatchTransferResult> => {
      const { wallet, address } = requireSigner(signer);
      return submitBatchTransfer({ ...input, from: address, wallet });
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.history(signer.address ?? "none") });
      for (const recipient of result.paid) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.account(recipient.destination) });
      }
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
  refetchInterval?: number;
  /** The signing wallet's XDR ceiling, which decides whether Aquarius is on the table. */
  maxScValType?: number;
}) {
  return useQuery<RouteQuote>({
    queryKey: ["chain", currentNetwork(), "swap-quote", input.send, input.receive, input.sendAmount, input.slippageBps ?? 100, input.maxScValType ?? null],
    queryFn: () =>
      quoteRoute({
        send: input.send,
        receive: input.receive,
        sendAmount: parseAmount(input.sendAmount),
        slippageBps: input.slippageBps ?? 100,
        maxScValType: input.maxScValType,
      }),
    enabled: (input.enabled ?? true) && input.sendAmount !== "" && Number(input.sendAmount) > 0,
    // A DEX quote is only good for a moment.
    staleTime: 5_000,
    refetchInterval: input.refetchInterval ?? 10_000,
  });
}

/** Runs a swap through the same path the smoke test uses, re-quoting at submit. */
export function useExecuteSwap(signer: Signer) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: {
      send: AssetRef | null;
      receive: AssetRef | null;
      sendAmount: bigint;
      slippageBps?: number;
      /** Which engine quoted the route the user is looking at. */
      engine?: SwapEngine;
    }): Promise<SwapResult> => {
      const { wallet, address } = requireSigner(signer);
      return submitRoute({
        send: input.send,
        receive: input.receive,
        sendAmount: input.sendAmount,
        slippageBps: input.slippageBps ?? 100,
        engine: input.engine ?? "sdex",
        source: address,
        wallet,
        maxScValType: wallet.maxScValType,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.history(signer.address ?? "none") });
    },
  });
}
