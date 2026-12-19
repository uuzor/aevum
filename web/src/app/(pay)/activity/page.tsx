"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount, usePaymentHistory } from "@/aevum/queries/useChain";
import type { HistoryEntry } from "@/aevum/stellar/history";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { groupByDay, HistoryRow } from "@/components/pay/HistoryRow";

type Filter = "all" | "swaps" | "sent" | "received";

// A swap is its own thing: it both leaves and arrives, so counting it as sent
// or received would misdescribe half of it.
const filters: { key: Filter; label: string; match: (entry: HistoryEntry) => boolean }[] = [
  { key: "all", label: "All", match: () => true },
  { key: "swaps", label: "Swaps", match: (entry) => entry.swap },
  { key: "sent", label: "Sent", match: (entry) => !entry.swap && entry.direction === "out" },
  { key: "received", label: "Received", match: (entry) => !entry.swap && entry.direction === "in" },
];

type PageState = "signed-out" | "loading" | "unreadable" | "unfunded" | "history-error" | "empty" | "ready";

export default function ActivityPage() {
  const { address, isAuthenticated } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const history = usePaymentHistory(isAuthenticated ? address : null);
  const [filter, setFilter] = useState<Filter>("all");

  const entries = useMemo(
    () => (history.data?.pages ?? []).flatMap((page) => page.entries),
    [history.data],
  );

  const match = filters.find((entry) => entry.key === filter)!.match;
  const groups = groupByDay(entries.filter(match));

  // The account read settles before the payment scan, so an address that is not
  // on the ledger says so instead of waiting out Horizon's 404 retries.
  const state: PageState = !isAuthenticated
    ? "signed-out"
    : account.isPending
      ? "loading"
      : account.isError
        ? "unreadable"
        : account.data?.exists === false
          ? "unfunded"
          : history.isPending
            ? "loading"
            : history.isError
              ? "history-error"
              : groups.length === 0
                ? "empty"
                : "ready";

  return (
    <>
      <div className="pay-page-title">
        <h1>Activity</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Every payment and swap in and out of this address, read from Stellar {net.label}.
        </p>
      </div>

      <div className="pay-filters" role="group" aria-label="Filter activity">
        {filters.map((entry) => (
          <button
            key={entry.key}
            type="button"
            aria-pressed={filter === entry.key}
            onClick={() => setFilter(entry.key)}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <section className="pay-card" style={{ paddingTop: 18 }}>
        {state === "ready" ? (
          groups.map((group) => (
            <div key={group.day}>
              <div className="pay-day">{group.day}</div>
              <div className="pay-list">
                {group.items.map((entry) => (
                  <HistoryRow key={entry.id} entry={entry} self={address} />
                ))}
              </div>
            </div>
          ))
        ) : state === "signed-out" ? (
          <div className="pay-empty">
            <p>Sign in to see your payments.</p>
            <span className="pay-sub">The list is your address's, so there is nothing to show until you sign in.</span>
            <div style={{ marginTop: 12 }}>
              <ConnectWalletButton />
            </div>
          </div>
        ) : state === "loading" ? (
          <div className="pay-empty" aria-live="polite">
            <p>Reading your payments from Horizon…</p>
          </div>
        ) : state === "unreadable" ? (
          <div className="pay-empty">
            <p>Could not read this account from Horizon.</p>
            <span className="pay-sub">That is a network problem, not an empty history.</span>
            <button
              type="button"
              className="pay-link"
              onClick={() => void account.refetch()}
              style={{ background: "none", border: 0, cursor: "pointer", font: "inherit", marginTop: 8 }}
            >
              Try again
            </button>
          </div>
        ) : state === "unfunded" ? (
          <div className="pay-empty">
            <p>This account isn't on the ledger yet, so it has no payments.</p>
            <span className="pay-sub">It needs XLM to exist at all. Anything sent to it before that fails.</span>
            <Link href="/receive" className="pay-link" style={{ display: "inline-block", marginTop: 10 }}>
              Receive XLM
            </Link>
          </div>
        ) : state === "history-error" ? (
          <div className="pay-empty">
            <p>Could not read your payments.</p>
            <span className="pay-sub">The account exists, but its payment scan failed. Try again in a moment.</span>
            <button
              type="button"
              className="pay-link"
              onClick={() => void history.refetch()}
              style={{ background: "none", border: 0, cursor: "pointer", font: "inherit", marginTop: 8 }}
            >
              Try again
            </button>
          </div>
        ) : (
          <div className="pay-empty">
            <p>
              {filter === "all" ? "No payments yet." : filter === "swaps" ? "No swaps yet." : `No ${filter} payments yet.`}
            </p>
            <span className="pay-sub">
              {filter === "swaps"
                ? "A swap lands here as a path payment to your own account: one asset out, another in."
                : "Payments you send and receive show up here as the ledger records them."}
            </span>
            <Link
              href={filter === "swaps" ? "/swap" : "/send"}
              className="pay-link"
              style={{ display: "inline-block", marginTop: 10 }}
            >
              {filter === "swaps" ? "Swap XLM for USDC" : `Send ${net.usdc.code}`}
            </Link>
          </div>
        )}
      </section>

      {state === "ready" && history.hasNextPage && (
        <div className="pay-acts">
          <button
            type="button"
            className="pay-btn dark"
            style={{ gridColumn: "1 / -1" }}
            disabled={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {history.isFetchingNextPage ? "Loading…" : "Load older payments"}
          </button>
        </div>
      )}

      <p className="pay-sub" style={{ textAlign: "center", fontSize: 12.5 }}>
        {isAuthenticated
          ? `Payments on Stellar ${net.label}. Tap a time to open the transaction on stellar.expert.`
          : "Nothing is loaded until you sign in — this list never shows demo rows."}
      </p>
    </>
  );
}
