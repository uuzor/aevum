"use client";

import { useMemo, useState } from "react";

import { useAssetSearch } from "@/aevum/queries/useChain";
import { identify, verifiedOn } from "@/aevum/stellar/catalog";
import type { AssetRef } from "@/aevum/stellar/account";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useWatchlist, type WatchEntry } from "@/aevum/watchlist";

import { CheckIcon, PlusIcon } from "./icons";
import { Sheet } from "./Sheet";
import { TokenLogo } from "./TokenLogo";

const issuerShort = (issuer: string) => `${issuer.slice(0, 5)}…${issuer.slice(-4)}`;

/** `CODE:ISSUER` or `CODE ISSUER`, for a token no one else holds yet. */
const PAIR = /^([A-Z0-9]{1,12})[\s:]+(G[A-Z2-7]{55})$/;

export function AddTokenSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [term, setTerm] = useState("");
  const network = useStellarNetwork();
  const search = useAssetSearch(term);
  const { add, remove, has } = useWatchlist();

  const manual = useMemo(() => {
    const match = PAIR.exec(term.trim().toUpperCase());
    return match === null ? null : ({ code: match[1], issuer: match[2] } as WatchEntry);
  }, [term]);

  const hits = useMemo(() => {
    const records = search.data ?? [];
    return [...records].sort((left, right) => {
      const rank = (hit: { code: string; issuer: string }) => (identify(hit).verified ? 0 : 1);
      return rank(left) - rank(right) || right.accounts - left.accounts;
    });
  }, [search.data]);

  const suggestions = verifiedOn(network).filter((entry) => entry.code !== networkConfig(network).usdc.code);

  const toggle = (entry: WatchEntry) => (has(entry) ? remove(entry) : add(entry));

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Add a token"
      sub="Search by asset code, or paste CODE:ISSUER to be exact."
    >
      <div className="pay-add">
        <input
          className="pay-input"
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          placeholder="EURC"
          aria-label="Asset code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
        />

        {suggestions.length > 0 && term.trim() === "" ? (
          <div className="pay-chips">
            {suggestions.map((entry) => {
              const asset: AssetRef = { code: entry.code, issuer: entry.issuer };
              const added = has(asset);
              return (
                <button
                  key={entry.issuer + entry.code}
                  type="button"
                  className="pay-chip"
                  aria-pressed={added}
                  onClick={() => toggle(asset)}
                >
                  {added ? <CheckIcon size={13} /> : <PlusIcon size={13} />}
                  {entry.code}
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="pay-addlist">
          {manual !== null ? (
            <div className="pay-row">
              <TokenLogo asset={manual} />
              <div className="pay-row-main">
                <div className="pay-row-title">{identify(manual).name}</div>
                <div className="pay-row-note">Not on this list yet · {issuerShort(manual.issuer)}</div>
              </div>
              <button type="button" className="pay-ib" aria-label={`Add ${manual.code}`} onClick={() => toggle(manual)}>
                {has(manual) ? <CheckIcon size={15} /> : <PlusIcon size={15} />}
              </button>
            </div>
          ) : null}

          {search.isPending && term.trim() !== "" ? <p className="pay-sub">Searching Horizon…</p> : null}

          {search.isError ? (
            <p className="pay-sub" role="alert">
              Horizon did not answer that search. Check the code and try again.
            </p>
          ) : null}

          {hits.map((hit) => {
            // Horizon hands back more than the pin needs; store only the pair.
            const entry: WatchEntry = { code: hit.code, issuer: hit.issuer };
            const identity = identify(entry);
            const added = has(entry);
            return (
              <div className="pay-row" key={`${hit.code}:${hit.issuer}`}>
                <TokenLogo asset={hit} />
                <div className="pay-row-main">
                  <div className="pay-row-title">{identity.name}</div>
                  <div className={`pay-row-note${identity.verified ? "" : " warn"}`}>
                    {identity.verified ? identity.domain : `Unverified · ${issuerShort(hit.issuer)}`} ·{" "}
                    {hit.accounts} {hit.accounts === 1 ? "holder" : "holders"}
                  </div>
                </div>
                <button
                  type="button"
                  className="pay-ib"
                  aria-label={added ? `Remove ${hit.code}` : `Add ${hit.code}`}
                  aria-pressed={added}
                  onClick={() => toggle(entry)}
                >
                  {added ? <CheckIcon size={15} /> : <PlusIcon size={15} />}
                </button>
              </div>
            );
          })}

          {!search.isPending && !search.isError && term.trim() !== "" && hits.length === 0 && manual === null ? (
            <p className="pay-sub">
              No issuer on {network} uses that code. Paste <code>CODE:ISSUER</code> to pin one that has no
              holders yet.
            </p>
          ) : null}

          {term.trim() === "" ? (
            <p className="pay-sub">
              Type a code to see every issuer using it. Anyone can issue a code, so check the issuer before
              you trust a row.
            </p>
          ) : null}
        </div>

        <p className="pay-sub">
          Pinned tokens are remembered in this browser only, and they never change what you hold — the chain
          is still the balance.
        </p>
      </div>
    </Sheet>
  );
}
