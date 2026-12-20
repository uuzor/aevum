"use client";

/**
 * Shared accounts and the approvals around them.
 *
 * Two things decide what this screen can do, and both come from the server: the
 * caller's role, and what `preview` says about a given amount. Nothing here
 * guesses a limit — a stale guess is how a child gets told "sent" and then reads
 * "refused" on the next screen.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { newIdempotencyKey } from "../api/client";
import type {
  AccountLimits,
  AccountRole,
  PayoutRequestState,
} from "../api/types";
import { queryKeys } from "./keys";
import { useSession } from "./useSession";

/** Approvals arrive from someone else's phone, so the account is polled. */
const ACCOUNT_POLL_MS = 12_000;

export function useAccounts() {
  const session = useSession();
  return useQuery({
    queryKey: queryKeys.accounts,
    queryFn: () => api.accounts.list(),
    enabled: session !== null,
  });
}

export function useAccount(id: string | null) {
  const session = useSession();
  return useQuery({
    queryKey: queryKeys.sharedAccount(id ?? "none"),
    queryFn: () => api.accounts.get(id as string),
    enabled: session !== null && id !== null,
    refetchInterval: ACCOUNT_POLL_MS,
  });
}

export function useAccountLedger(id: string | null) {
  const session = useSession();
  return useQuery({
    queryKey: queryKeys.sharedAccountLedger(id ?? "none"),
    queryFn: () => api.accounts.ledger(id as string, 25),
    enabled: session !== null && id !== null,
  });
}

export function usePayoutRequests(id: string | null, state?: PayoutRequestState) {
  const session = useSession();
  return useQuery({
    queryKey: queryKeys.payoutRequests(id ?? "none", state),
    queryFn: () => api.payoutRequests.list(id as string, state),
    enabled: session !== null && id !== null,
    refetchInterval: ACCOUNT_POLL_MS,
  });
}

/** Everything a decision changes: the account, its queue and its book. */
function invalidateAccount(client: ReturnType<typeof useQueryClient>, id: string) {
  void client.invalidateQueries({ queryKey: queryKeys.sharedAccount(id) });
  void client.invalidateQueries({ queryKey: queryKeys.sharedAccountLedger(id) });
  void client.invalidateQueries({ queryKey: ["accounts", id, "requests"] });
  void client.invalidateQueries({ queryKey: queryKeys.accounts });
}

export function useCreateAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; kind?: "household" | "team"; limits?: Partial<AccountLimits> }) =>
      api.accounts.create(input),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.accounts });
    },
  });
}

export function useAddMember(accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { address: string; role: AccountRole }) =>
      api.accounts.addMember(accountId, input),
    onSuccess: () => invalidateAccount(client, accountId),
  });
}

export function useRemoveMember(accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (memberId: string) => api.accounts.removeMember(accountId, memberId),
    onSuccess: () => invalidateAccount(client, accountId),
  });
}

export function useUpdateLimits(accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (limits: Partial<AccountLimits>) => api.accounts.updateLimits(accountId, limits),
    onSuccess: () => invalidateAccount(client, accountId),
  });
}

export function useCreateFamilyWallet(accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (label?: string) =>
      api.accounts.createWallet(accountId, label === undefined ? {} : { label }, newIdempotencyKey()),
    onSuccess: () => invalidateAccount(client, accountId),
  });
}

export function useRequestPayout(accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: {
      walletId: string;
      assetId: string;
      amount: string;
      recipientAddress: string;
      memo?: string;
    }) => api.payoutRequests.create(accountId, input, newIdempotencyKey()),
    onSuccess: () => invalidateAccount(client, accountId),
  });
}

export function useApproveRequest(accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (requestId: string) => api.payoutRequests.approve(accountId, requestId),
    onSuccess: () => invalidateAccount(client, accountId),
  });
}

export function useDenyRequest(accountId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { requestId: string; reason?: string }) =>
      api.payoutRequests.deny(accountId, input.requestId, input.reason),
    onSuccess: () => invalidateAccount(client, accountId),
  });
}

/** Asks the server what an amount would do, without moving anything. */
export function usePreviewPayout(accountId: string) {
  return useMutation({
    mutationFn: (input: { assetId: string; amount: string }) =>
      api.accounts.preview(accountId, input),
  });
}
