"use client";

import { useState } from "react";

import { DECIMALS, formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount } from "@/aevum/queries/useChain";
import { useTokenPrice } from "@/aevum/queries/usePrices";
import type { AssetRef } from "@/aevum/stellar/account";
import { identify } from "@/aevum/stellar/catalog";
import { useWatchlist } from "@/aevum/watchlist";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";

import { AddTokenSheet } from "./AddTokenSheet";
import { CloseIcon, PlusIcon } from "./icons";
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
const keyOf = (asset: AssetRef | null) => (asset === null ? "XLM" : `${asset.code}:${asset.issuer}`);

interface Row {
  asset: AssetRef | null;
  /** Stroops held, or null when the row is only pinned and never held. */
  held: bigint | null;
  pinned: boolean;
}

function TokenRow({ row, dollar, onUnpin }: { row: Row; dollar: AssetRef; onUnpin: () => void }) {
  const { price, isPending } = useTokenPrice(row.asset);
  const identity = identify(row.asset);
  const worth = price === null || row.held === null ? null : (Number(row.held) / 10 ** DECIMALS) * price;

  return (
    <div className="pay-row">
      <TokenLogo asset={row.asset} />
      <div className="pay-row-main">
        <div className="pay-row-title">{identity.name}</div>
        <div className={`pay-row-note${identity.verified ? "" : " warn"}`}>
          {row.pinned ? "Pinned · " : ""}
          {identity.kind === "native"
            ? "Native · pays every fee"
            : identity.verified
              ? `${row.asset?.code} · ${identity.domain}`
              : `Unverified · ${shortIssuer(row.asset?.issuer ?? "")}`}
        </div>
      </div>
      <div className="pay-row-amt">
        <span className="a">
          {row.held === null ? "—" : `${formatAmount(row.held)} ${row.asset?.code ?? "XLM"}`}
        </span>
        <span className="st">
          {price === null
            ? isPending
              ? "pricing…"
              : "no quote"
            : worth === null
              ? unit.format(price)
              : `${unit.format(price)} · ${value.format(worth)}`}
        </span>
      </div>
      {row.pinned ? (
        <button type="button" className="pay-ib sm" aria-label={`Remove ${identity.name}`} onClick={onUnpin}>
          <CloseIcon size={13} />
        </button>
      ) : null}
    </div>
  );
}

/**
 * What the address actually holds, one row per trustline plus XLM, priced
 * against USDC on the Stellar DEX — plus anything the user pinned by hand,
 * which lives in localStorage and never invents a balance.
 */
export function TokenList() {
  const [tab, setTab] = useState<"tokens" | "stocks">("tokens");
  const [adding, setAdding] = useState(false);
  const { address, isAuthenticated } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const { entries: pinned, remove } = useWatchlist();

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
  const heldAssets = account.data.balances.map((entry) => entry.asset).filter((asset): asset is AssetRef => asset !== null);
  const held = new Set(account.data.balances.map((entry) => keyOf(entry.asset)));
  const rows: Row[] = [
    ...account.data.balances.map((entry) => ({ asset: entry.asset, held: entry.balance, pinned: false })),
    ...pinned
      .filter((entry) => !held.has(keyOf(entry)))
      .map((entry) => ({ asset: entry as AssetRef, held: null, pinned: true })),
  ];
  // Native first, then the dollar leg, then the rest by code: a stable order is
  // easier to scan than one that reshuffles as prices move.
  rows.sort((left, right) => {
    const rank = (row: Row) => (row.asset === null ? 0 : row.asset.code === dollar.code ? 1 : 2);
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
        <div className="pay-head-right">
          {tab === "tokens" ? (
            <span className="pay-sub" style={{ fontSize: 12.5 }}>
              Priced in {dollar.code}
            </span>
          ) : null}
          {tab === "tokens" ? (
            <button type="button" className="pay-ib" aria-label="Add a token" onClick={() => setAdding(true)}>
              <PlusIcon size={17} />
            </button>
          ) : null}
        </div>
      </div>

      {tab === "stocks" ? (
        <StocksPanel />
      ) : (
        <div className="pay-list">
          {rows.map((row) => (
            <TokenRow
              key={keyOf(row.asset)}
              row={row}
              dollar={dollar}
              onUnpin={() => row.asset !== null && remove(row.asset)}
            />
          ))}
        </div>
      )}

      <AddTokenSheet open={adding} onClose={() => setAdding(false)} held={heldAssets} />
    </section>
  );
}
