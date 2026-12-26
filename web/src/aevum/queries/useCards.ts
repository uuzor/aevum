"use client";

/**
 * Cards for agents.
 *
 * The chain is the authority here, so every mutation ends by re-reading the card
 * rather than by patching a local copy: a limit the server believes in and the
 * contract does not is exactly the bug this feature exists to avoid.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "../api";
import type { CardAgentView, CardDetailView, CardView } from "../api/types";
import { queryKeys } from "./keys";
import { useSession } from "./useSession";

export function useCardNetwork() {
  return useQuery({
    queryKey: queryKeys.cardNetwork,
    queryFn: () => api.cards.network(),
    staleTime: 10 * 60 * 1000,
  });
}

export function useCards(accountId: string | null) {
  const session = useSession();
  return useQuery({
    queryKey: queryKeys.cards(accountId ?? "none"),
    queryFn: () => api.cards.list(accountId as string),
    enabled: session !== null && accountId !== null,
  });
}

export function useCard(accountId: string | null, cardId: string | null) {
  const session = useSession();
  return useQuery({
    queryKey: queryKeys.card(accountId ?? "none", cardId ?? "none"),
    queryFn: () => api.cards.get(accountId as string, cardId as string),
    enabled: session !== null && accountId !== null && cardId !== null,
    // A charge lands when an agent spends, and nothing here causes it.
    refetchInterval: 8000,
  });
}

/** Shared invalidation: a card's own key, its list, and its account's feed. */
function useRefresh(accountId: string | null, cardId?: string | null) {
  const client = useQueryClient();
  return (card?: CardView | CardAgentView) => {
    if (cardId != null) void client.invalidateQueries({ queryKey: queryKeys.card(accountId ?? "none", cardId) });
    void client.invalidateQueries({ queryKey: queryKeys.cards(accountId ?? "none") });
  };
}

export function useCreateCard(accountId: string | null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { label: string; asset: string }) =>
      api.cards.create(accountId as string, input),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.cards(accountId ?? "none") }),
  });
}

export function useActivateCard(accountId: string | null, cardId: string | null) {
  const refresh = useRefresh(accountId, cardId);
  return useMutation({
    mutationFn: (input: { smartAccount: string; credentialId: string; wasmHash: string }) =>
      api.cards.activate(accountId as string, cardId as string, input),
    onSuccess: refresh,
  });
}

export function useFundCard(accountId: string | null, cardId: string | null) {
  const refresh = useRefresh(accountId, cardId);
  return useMutation({
    mutationFn: (amount: string) => api.cards.fund(accountId as string, cardId as string, amount),
    onSuccess: refresh,
  });
}

export function useCardSwitch(accountId: string | null, cardId: string | null, action: "freeze" | "unfreeze") {
  const refresh = useRefresh(accountId, cardId);
  return useMutation({
    mutationFn: () =>
      action === "freeze"
        ? api.cards.freeze(accountId as string, cardId as string)
        : api.cards.unfreeze(accountId as string, cardId as string),
    onSuccess: refresh,
  });
}

export function useIssueAgent(accountId: string | null, cardId: string | null) {
  const refresh = useRefresh(accountId, cardId);
  return useMutation({
    mutationFn: (input: { label: string; limit: string }) =>
      api.cards.issueAgent(accountId as string, cardId as string, input),
    onSuccess: () => refresh(),
  });
}

export function useConfirmAgent(accountId: string | null, cardId: string | null) {
  const refresh = useRefresh(accountId, cardId);
  return useMutation({
    mutationFn: (input: { agentId: string; ruleId: number }) =>
      api.cards.confirmAgent(accountId as string, cardId as string, input.agentId, input.ruleId),
    onSuccess: refresh,
  });
}

export function useRevokeAgent(accountId: string | null, cardId: string | null) {
  const refresh = useRefresh(accountId, cardId);
  return useMutation({
    mutationFn: (agentId: string) => api.cards.revokeAgent(accountId as string, cardId as string, agentId),
    onSuccess: refresh,
  });
}

export type { CardDetailView };
