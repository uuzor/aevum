"use client";

import { useState } from "react";

import { DECIMALS, formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount } from "@/aevum/queries/useChain";
import { useTokenPrice } from "@/aevum/queries/usePrices";
import type { AssetBalance, AssetRef } from "@/aevum/stellar/account";
import { identify } from "@/aevum/stellar/catalog";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";

import { StocksPanel } from "./StocksPanel";
import { TokenLogo } from "./TokenLogo";

const value = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const unit = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

const shortIssuer = (issuer: string) => `${issuer.slice(0, 5)}…${issuer.slice(-4)}`;

function TokenRow({ entry, dollar }: { entry: AssetBalance; dollar: AssetRef }) {
  const { price, isPending } = useTokenPrice(entry.asset);
  const identity = identify(entry.asset);
  const held = entry.balance;
  const worth = price === null ? null : (Number(held) / 10 ** DECIMALS) * price;

  return (
    <div className="pay-row">
      <TokenLogo asset={entry.asset} />
      <div className="pay-row-main">
        <div className="pay-row-title">{identity.name}</div>
        <div className={`pay-row-note${identity.verified ? "" : " warn"}`}>
          {identity.kind === "native"
            ? "Native · pays every fee"
            : identity.verified
              ? `${entry.asset?.code} · ${identity.domain}`
              : `Unverified · ${shortIssuer(entry.asset?.issuer ?? "")}`}
        </div>
      </div>
      <div className="pay-row-amt">
        <span className="a">
          {formatAmount(held)} {entry.asset?.code ?? "XLM"}
        </span>
        <span className="st">
          {price === null
            ? isPending
              ? "pricing…"
              : "no quote"
            : `${unit.format(price)} · ${value.format(worth ?? 0)}`}
        </span>
      </div>
    </div>
  );
}

/**
 * What the address actually holds, one row per trustline plus XLM, priced
 * against USDC on the Stellar DEX. Codes are shown as identities only when the
 * issuer is one the catalog can vouch for.
 */
export function TokenList() {
  const [tab, setTab] = useState<"tokens" | "stocks">("tokens");
  const { address, isAuthenticated } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);

  if (!isAuthenticated || address === null) return null;
  if (account.isPending) {
    return (
      <section className="pay-card" aria-label="Tokens" aria-live="polite">
        <p className="pay-sub">Reading your tokens from Stellar…</p>
      </section>
    );
  }
  if (account.isError) {
    return (
      <section className="pay-card" aria-label="Tokens">
        <p className="pay-sub" role="alert">
          Couldn't read this account from Horizon, so there is no token list to show.
        </p>
      </section>
    );
  }
  if (!account.data.exists) return null;

  const dollar: AssetRef = { code: net.usdc.code, issuer: net.usdc.issuer };
  // Native first, then the dollar leg, then the rest by code: a stable order is
  // easier to scan than one that reshuffles as prices move.
  const rows = [...account.data.balances].sort((left, right) => {
    const rank = (entry: AssetBalance) =>
      entry.asset === null ? 0 : entry.asset.code === dollar.code ? 1 : 2;
    return rank(left) - rank(right) || (left.asset?.code ?? "").localeCompare(right.asset?.code ?? "");
  });

  return (
    <section className="pay-card" aria-label="Tokens and stocks">
      <div className="pay-head">
        <div className="pay-filters" role="tablist" aria-label="Holdings">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "tokens"}
            aria-pressed={tab === "tokens"}
            onClick={() => setTab("tokens")}
          >
            Tokens
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "stocks"}
            aria-pressed={tab === "stocks"}
            onClick={() => setTab("stocks")}
          >
            Stocks
          </button>
        </div>
        {tab === "tokens" ? (
          <span className="pay-sub" style={{ fontSize: 12.5 }}>
            Priced in {dollar.code}
          </span>
        ) : null}
      </div>

      {tab === "stocks" ? (
        <StocksPanel />
      ) : (
        <div className="pay-list">
          {rows.map((entry) => (
            <TokenRow key={`${entry.asset?.code ?? "XLM"}:${entry.asset?.issuer ?? "native"}`} entry={entry} dollar={dollar} />
          ))}
        </div>
      )}
    </section>
  );
}
