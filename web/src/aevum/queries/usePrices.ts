"use client";

/**
 * Fiat prices, read from the one dollar leg this app has: USDC.
 *
 * A price is a path-finding quote — ten units of the asset, sold for USDC — so
 * what is shown is a rate the DEX would fill right now, not a hardcoded number.
 * USDC is the unit itself, so its price is one by definition.
 */
import { useQuery } from "@tanstack/react-query";
import { networkConfig, useStellarNetwork } from "../network";
import type { AssetRef } from "../stellar/account";
import { toAsset } from "../stellar/build";
import { server } from "../stellar/horizon";
import { quoteSwap } from "../stellar/swap";
import { queryKeys } from "./keys";

const PROBE = "10";

export interface TokenPrice {
  /** USD per whole token; null when the DEX has no path to USDC. */
  price: number | null;
  isPending: boolean;
}

export function useTokenPrice(asset: AssetRef | null): TokenPrice {
  const net = networkConfig(useStellarNetwork());
  const dollar: AssetRef = { code: net.usdc.code, issuer: net.usdc.issuer };
  const isDollar = asset !== null && asset.code === dollar.code && asset.issuer === dollar.issuer;

  const quote = useQuery({
    queryKey: queryKeys.price(asset?.code ?? "native", asset?.issuer ?? null),
    queryFn: () => quoteSwap(server(), { send: toAsset(asset), receive: toAsset(dollar), sendAmount: PROBE }),
    enabled: !isDollar,
    staleTime: 30_000,
    refetchInterval: 60_000,
    // A token nobody quotes is a normal state, not a failure to retry.
    retry: false,
  });

  if (isDollar) return { price: 1, isPending: false };
  if (quote.data !== undefined) {
    const price = Number(quote.data.expectedReceive) / Number(PROBE);
    return { price: Number.isFinite(price) && price > 0 ? price : null, isPending: false };
  }
  return { price: null, isPending: quote.isPending };
}
