"use client";

import { useMemo, useState } from "react";

import { useStellarNetwork } from "@/aevum/network";
import { useAssetSearch } from "@/aevum/queries/useChain";
import type { AssetRef } from "@/aevum/stellar/account";
import { identify, VERIFIED_ASSETS } from "@/aevum/stellar/catalog";
import { useWatchlist, type WatchEntry } from "@/aevum/watchlist";

import { CheckIcon, PlusIcon } from "./icons";
import { Sheet } from "./Sheet";
import { TokenLogo } from "./TokenLogo";

const issuerShort = (issuer: string) => `${issuer.slice(0, 5)}…${issuer.slice(-4)}`;
const keyOf = (asset: AssetRef) => `${asset.code}:${asset.issuer}`;

/** `CODE:ISSUER` or `CODE ISSUER`, for a token no one else holds yet. */
const PAIR = /^([A-Z0-9]{1,12})[\s:]+(G[A-Z2-7]{55})$/;

const KIND_ORDER = { stablecoin: 0, fund: 1, token: 2 } as const;
/** The dollar first, then the euro, then the rest of each group by code. */
const CODE_RANK: Record<string, number> = { USDC: 0, EURC: 1 };

export function AddTokenSheet({
  open,
  onClose,
  held,
}: {
  open: boolean;
  onClose: () => void;
  held: readonly AssetRef[];
}) {
  const [term, setTerm] = useState("");
  const network = useStellarNetwork();
  const search = useAssetSearch(term);
  const { add, remove, has } = useWatchlist();

  const heldKeys = useMemo(() => new Set(held.map(keyOf)), [held]);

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

  // Hardcoded, so nobody has to hunt for an issuer address to add a dollar or a
  // euro. Everything else is one search away. Tokens verified on the other
  // network stay in the list, greyed out, so the catalog is the same everywhere.
  const catalog = useMemo(
    () =>
      [...VERIFIED_ASSETS].sort(
        (left, right) =>
          Number(right.network === network) - Number(left.network === network) ||
          KIND_ORDER[left.kind] - KIND_ORDER[right.kind] ||
          (CODE_RANK[left.code] ?? 9) - (CODE_RANK[right.code] ?? 9) ||
          left.code.localeCompare(right.code),
      ),
    [network],
  );

  const toggle = (entry: WatchEntry) => (has(entry) ? remove(entry) : add(entry));
  const searching = term.trim() !== "";

  return (
    <Sheet open={open} onClose={onClose} title="Add a token" sub="Pick a token, or search any asset code.">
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
              <div className="pay-addsection">Verified tokens</div>
              {catalog.map((entry) => {
                const asset: AssetRef = { code: entry.code, issuer: entry.issuer };
                const isHeld = heldKeys.has(keyOf(asset));
                const added = has(asset);
                const reachable = entry.network === network;
                return (
                  <div className={`pay-row${reachable ? "" : " muted"}`} key={keyOf(asset)}>
                    <TokenLogo asset={asset} />
                    <div className="pay-row-main">
                      <div className="pay-row-title" title={entry.name}>
                        {entry.name}
                      </div>
                      <div className="pay-row-note">
                        {entry.code} · {reachable ? entry.domain : `${entry.network} only`}
                        {reachable && entry.proof === "known" ? " · testnet issuer" : ""}
                      </div>
                    </div>
                    {!reachable ? (
                      <span className="pay-tag">{entry.network}</span>
                    ) : isHeld ? (
                      <span className="pay-tag">Held</span>
                    ) : (
                      <button
                        type="button"
                        className="pay-ib"
                        aria-label={added ? `Remove ${entry.code}` : `Add ${entry.code}`}
                        aria-pressed={added}
                        onClick={() => toggle(asset)}
                      >
                        {added ? <CheckIcon size={15} /> : <PlusIcon size={15} />}
                      </button>
                    )}
                  </div>
                );
              })}

            </>
          ) : null}

          {searching && manual !== null ? (
            <div className="pay-row">
              <TokenLogo asset={manual} />
              <div className="pay-row-main">
                <div className="pay-row-title">{identify(manual).name}</div>
                <div className="pay-row-note">Not in the catalog · {issuerShort(manual.issuer)}</div>
              </div>
              <button type="button" className="pay-ib" aria-label={`Add ${manual.code}`} onClick={() => toggle(manual)}>
                {has(manual) ? <CheckIcon size={15} /> : <PlusIcon size={15} />}
              </button>
            </div>
          ) : null}

          {search.isPending && searching ? <p className="pay-sub">Searching Horizon…</p> : null}

          {search.isError ? (
            <p className="pay-sub" role="alert">
              Horizon did not answer that search. Check the code and try again.
            </p>
          ) : null}

          {searching
            ? hits.map((hit) => {
                // Horizon hands back more than the pin needs; store only the pair.
                const entry: WatchEntry = { code: hit.code, issuer: hit.issuer };
                const identity = identify(entry);
                const added = has(entry);
                const isHeld = heldKeys.has(keyOf(entry));
                return (
                  <div className="pay-row" key={keyOf(entry)}>
                    <TokenLogo asset={entry} />
                    <div className="pay-row-main">
                      <div className="pay-row-title">{identity.name}</div>
                      <div className={`pay-row-note${identity.verified ? "" : " warn"}`}>
                        {identity.verified ? identity.domain : `Unverified · ${issuerShort(hit.issuer)}`} ·{" "}
                        {hit.accounts} {hit.accounts === 1 ? "holder" : "holders"}
                      </div>
                    </div>
                    {isHeld ? (
                      <span className="pay-tag">Held</span>
                    ) : (
                      <button
                        type="button"
                        className="pay-ib"
                        aria-label={added ? `Remove ${hit.code}` : `Add ${hit.code}`}
                        aria-pressed={added}
                        onClick={() => toggle(entry)}
                      >
                        {added ? <CheckIcon size={15} /> : <PlusIcon size={15} />}
                      </button>
                    )}
                  </div>
                );
              })
            : null}

          {!search.isPending && !search.isError && searching && hits.length === 0 && manual === null ? (
            <p className="pay-sub">
              No issuer on {network} uses that code. Paste <code>CODE:ISSUER</code> to pin one that has no
              holders yet.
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
