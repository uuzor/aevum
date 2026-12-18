"use client";

import { DECIMALS, formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount } from "@/aevum/queries/useChain";
import { useTokenPrice } from "@/aevum/queries/usePrices";
import type { AssetBalance, AssetRef } from "@/aevum/stellar/account";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";

const value = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const unit = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

function hueOf(code: string): number {
  let sum = 0;
  for (const char of code) sum += char.charCodeAt(0);
  return sum % 360;
}

function Glyph({ entry, dollar }: { entry: AssetBalance; dollar: AssetRef }) {
  if (entry.asset === null) {
    return (
      <span className="pay-av token xlm" aria-hidden="true">
        ✦
      </span>
    );
  }
  const isDollar = entry.asset.code === dollar.code && entry.asset.issuer === dollar.issuer;
  return (
    <span className="pay-av token" style={{ "--h": isDollar ? 214 : hueOf(entry.asset.code) } as React.CSSProperties} aria-hidden="true">
      {isDollar ? "$" : entry.asset.code.slice(0, 1)}
    </span>
  );
}

function TokenRow({ entry, dollar }: { entry: AssetBalance; dollar: AssetRef }) {
  const { price, isPending } = useTokenPrice(entry.asset);
  const code = entry.asset?.code ?? "XLM";
  const isDollar = entry.asset !== null && entry.asset.code === dollar.code && entry.asset.issuer === dollar.issuer;
  const name = entry.asset === null ? "Stellar" : isDollar ? "USD Coin" : entry.asset.code;
  const held = entry.balance;
  const worth = price === null ? null : (Number(held) / 10 ** DECIMALS) * price;

  return (
    <div className="pay-row">
      <Glyph entry={entry} dollar={dollar} />
      <div className="pay-row-main">
        <div className="pay-row-title">{name}</div>
        <div className="pay-row-note">
          {entry.asset === null
            ? "Native · pays every fee"
            : `Issued by ${entry.asset.issuer.slice(0, 5)}…${entry.asset.issuer.slice(-4)}`}
        </div>
      </div>
      <div className="pay-row-amt">
        <span className="a">
          {formatAmount(held)} {code}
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
 * What the address actually holds, one row per trustline plus XLM, with each
 * line priced against USDC on the Stellar DEX.
 */
export function TokenList() {
  const { address, isAuthenticated } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const dollar: AssetRef = { code: net.usdc.code, issuer: net.usdc.issuer };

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

  // Native first, then the dollar leg, then the rest by code: a stable order is
  // easier to scan than one that reshuffles as prices move.
  const rows = [...account.data.balances].sort((left, right) => {
    const rank = (entry: AssetBalance) =>
      entry.asset === null ? 0 : entry.asset.code === dollar.code ? 1 : 2;
    return rank(left) - rank(right) || (left.asset?.code ?? "").localeCompare(right.asset?.code ?? "");
  });

  return (
    <section className="pay-card" aria-label="Tokens">
      <div className="pay-head">
        <h2 style={{ fontSize: 17, fontWeight: 600, letterSpacing: "-0.02em" }}>Tokens</h2>
        <span className="pay-sub" style={{ fontSize: 12.5 }}>
          Priced in {dollar.code}
        </span>
      </div>
      <div className="pay-list">
        {rows.map((entry) => (
          <TokenRow key={entry.asset?.code ?? "XLM"} entry={entry} dollar={dollar} />
        ))}
      </div>
    </section>
  );
}
