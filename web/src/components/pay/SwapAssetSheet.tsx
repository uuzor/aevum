"use client";

/**
 * Pick the asset for one side of a swap.
 *
 * Balances first, because that is what people swap out of, then the verified
 * catalog, then a search for anything else — with the issuer address shown on
 * every result, since a code alone identifies nothing.
 */
import { useMemo, useState } from "react";

import { formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAssetSearch } from "@/aevum/queries/useChain";
import { sameAsset, type AssetRef } from "@/aevum/stellar/account";
import { identify, VERIFIED_ASSETS } from "@/aevum/stellar/catalog";

import { Sheet } from "./Sheet";
import { TokenLogo } from "./TokenLogo";

const issuerShort = (issuer: string) => `${issuer.slice(0, 5)}…${issuer.slice(-4)}`;
const PAIR = /^([A-Z0-9]{1,12})[\s:]+(G[A-Z2-7]{55})$/;
const CODE_RANK: Record<string, number> = { USDC: 0, EURC: 1 };

export interface HeldAsset {
  asset: AssetRef | null;
  balance: bigint;
}

export function SwapAssetSheet({
  open,
  title,
  exclude,
  held,
  onSelect,
  onClose,
}: {
  open: boolean;
  title: string;
  /** The asset on the other side, which cannot be chosen twice. */
  exclude?: AssetRef | null;
  held: readonly HeldAsset[];
  onSelect: (asset: AssetRef | null) => void;
  onClose: () => void;
}) {
  const [term, setTerm] = useState("");
  const network = useStellarNetwork();
  const search = useAssetSearch(term);
  const searching = term.trim() !== "";

  const blocked = (asset: AssetRef | null) => exclude !== undefined && sameAsset(asset, exclude);

  const balances = useMemo(
    () => [...held].filter((entry) => !blocked(entry.asset)).sort((l, r) => Number(r.balance - l.balance)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- blocked() reads `exclude` only
    [held, exclude],
  );

  const catalog = useMemo(
    () =>
      [...VERIFIED_ASSETS]
        .filter((entry) => !blocked({ code: entry.code, issuer: entry.issuer }))
        // A code issued on both networks shows once: the reachable one wins.
        .filter(
          (entry) =>
            entry.network === network || !VERIFIED_ASSETS.some((other) => other.network === network && other.code === entry.code),
        )
        .sort(
          (left, right) =>
            Number(right.network === network) - Number(left.network === network) ||
            (CODE_RANK[left.code] ?? 9) - (CODE_RANK[right.code] ?? 9) ||
            left.code.localeCompare(right.code),
        ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- blocked() reads `exclude` only
    [network, exclude],
  );

  const manual = useMemo(() => {
    const match = PAIR.exec(term.trim().toUpperCase());
    return match === null ? null : ({ code: match[1], issuer: match[2] } as AssetRef);
  }, [term]);

  const hits = useMemo(() => {
    const records = search.data ?? [];
    return [...records]
      .filter((hit) => !blocked({ code: hit.code, issuer: hit.issuer }))
      .sort((left, right) => {
        const rank = (hit: { code: string; issuer: string }) => (identify(hit).verified ? 0 : 1);
        return rank(left) - rank(right) || right.accounts - left.accounts;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- blocked() reads `exclude` only
  }, [search.data, exclude]);

  const choose = (asset: AssetRef | null) => {
    onSelect(asset);
    onClose();
  };

  const row = (asset: AssetRef | null, name: string, note: string, right: string, disabled = false) => (
    <button
      key={asset === null ? "native" : `${asset.code}:${asset.issuer}`}
      type="button"
      className={`pay-row${disabled ? " muted" : ""}`}
      disabled={disabled}
      onClick={() => choose(asset)}
    >
      <TokenLogo asset={asset} />
      <div className="pay-row-main">
        <div className="pay-row-title">{name}</div>
        <div className="pay-row-note">{note}</div>
      </div>
      <span className="pay-row-amt">
        <span className="a">{right}</span>
      </span>
    </button>
  );

  return (
    <Sheet open={open} onClose={onClose} title={title} sub="Balances first, then the verified catalog.">
      <div className="pay-add">
        <input
          className="pay-input"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          placeholder="Search a code, e.g. EURC"
          aria-label="Asset code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
        />

        <div className="pay-addlist">
          {!searching ? (
            <>
              <div className="pay-addsection">In your wallet</div>
              {balances.length === 0 ? (
                <p className="pay-sub">Nothing held yet.</p>
              ) : (
                balances.map((entry) =>
                  row(
                    entry.asset,
                    identify(entry.asset).name,
                    entry.asset === null ? "Native · pays the fee" : `${entry.asset.code} · ${issuerShort(entry.asset.issuer)}`,
                    formatAmount(entry.balance),
                  ),
                )
              )}

              <div className="pay-addsection" style={{ paddingTop: 10 }}>
                Verified tokens
              </div>
              {catalog.map((entry) => {
                const asset: AssetRef = { code: entry.code, issuer: entry.issuer };
                const reachable = entry.network === network;
                return row(
                  asset,
                  entry.name,
                  `${entry.code} · ${reachable ? entry.domain : `${entry.network} only`}`,
                  "",
                  !reachable,
                );
              })}
            </>
          ) : null}

          {searching && manual !== null ? row(manual, manual.code, `Not in the catalog · ${issuerShort(manual.issuer)}`, "") : null}

          {searching && search.isPending ? <p className="pay-sub">Searching Horizon…</p> : null}

          {searching
            ? hits.map((hit) =>
                row(
                  { code: hit.code, issuer: hit.issuer },
                  identify(hit).name,
                  `${identify(hit).verified ? identify(hit).domain : "Unverified"} · ${issuerShort(hit.issuer)}`,
                  `${hit.accounts}`,
                ),
              )
            : null}

          {searching && !search.isPending && hits.length === 0 && manual === null ? (
            <p className="pay-sub">
              Nothing on {network} uses that code. Paste <code>CODE:ISSUER</code> to use an asset directly.
            </p>
          ) : null}
        </div>

        <p className="pay-sub">{networkConfig(network).label} · every row shows the issuer, because a code identifies nothing.</p>
      </div>
    </Sheet>
  );
}
