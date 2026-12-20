"use client";

/**
 * The Earn tab's data: the vault's own numbers, and the two writes that change
 * them. Everything comes from the contract — there is no local ledger of
 * deposits, so a withdrawal made on another device shows up here on the next
 * poll.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { networkConfig, useStellarNetwork } from "../network";
import {
  depositToVault,
  readVault,
  readVenueApr,
  withdrawFromVault,
  type VaultConfig,
  type VaultRead,
} from "../stellar/vault";
import type { WalletAdapter } from "../stellar/wallet";
import { READ_SOURCE } from "../yield/venues";
import { queryKeys } from "./keys";

export interface VaultView extends VaultRead {
  /** Each venue's own supply rate, 7dp, in the order of `venues`. */
  aprs: (bigint | null)[];
}

export function vaultConfig(): VaultConfig | null {
  const net = networkConfig();
  if (net.vault === null) return null;
  return { rpcUrl: net.sorobanRpcUrl, networkPassphrase: net.networkPassphrase, vault: net.vault };
}

/**
 * Reads need a source account that exists. A connected wallet is the natural
 * one; before sign-in the public read cursor keeps the numbers on screen.
 */
export function useVault(address: string | null) {
  const net = networkConfig(useStellarNetwork());

  return useQuery<VaultView>({
    queryKey: ["vault", net.key, address ?? "anon"],
    queryFn: async () => {
      if (net.vault === null) throw new Error("no vault on this network");
      const config: VaultConfig = {
        rpcUrl: net.sorobanRpcUrl,
        networkPassphrase: net.networkPassphrase,
        vault: net.vault,
      };
      const source = address ?? READ_SOURCE[net.key];
      const snapshot = await readVault(config, { source, user: address });
      const aprs = await Promise.all(
        snapshot.venues.map((venue) => readVenueApr(config, source, venue)),
      );
      return { ...snapshot, aprs };
    },
    enabled: net.vault !== null,
    refetchInterval: 20_000,
  });
}

export interface VaultSigner {
  wallet: WalletAdapter | null;
  address: string | null;
}

function requireSigner(signer: VaultSigner, net: ReturnType<typeof networkConfig>): {
  wallet: WalletAdapter;
  address: string;
  config: VaultConfig;
} {
  if (signer.wallet === null && signer.address !== null) {
    throw new Error("this browser holds no key for this wallet — verify this device before signing");
  }
  if (signer.wallet === null || signer.address === null) throw new Error("connect a wallet first");
  if (net.vault === null) throw new Error(`no vault is deployed on ${net.label}`);
  return {
    wallet: signer.wallet,
    address: signer.address,
    config: { rpcUrl: net.sorobanRpcUrl, networkPassphrase: net.networkPassphrase, vault: net.vault },
  };
}

export function useDepositToVault(signer: VaultSigner) {
  const net = networkConfig(useStellarNetwork());
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (amount: bigint) => {
      const { wallet, address, config } = requireSigner(signer, net);
      return depositToVault(config, { from: address, amount, wallet });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vault", net.key, signer.address ?? "anon"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.history(signer.address ?? "none") });
    },
  });
}

export function useWithdrawFromVault(signer: VaultSigner) {
  const net = networkConfig(useStellarNetwork());
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (shares: bigint) => {
      const { wallet, address, config } = requireSigner(signer, net);
      return withdrawFromVault(config, { from: address, to: address, shares, wallet });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["vault", net.key, signer.address ?? "anon"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.account(signer.address ?? "none") });
      void queryClient.invalidateQueries({ queryKey: queryKeys.history(signer.address ?? "none") });
    },
  });
}
