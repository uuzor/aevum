"use client";

import { useState } from "react";
import { ActivityRow, groupByDay } from "@/components/pay/ActivityRow";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { useNetwork } from "@/lib/network";
import { usePay } from "@/lib/pay/store";
import type { Txn } from "@/lib/pay/types";

type Filter = "all" | "sent" | "received" | "savings";

const filters: { key: Filter; label: string; match: (txn: Txn) => boolean }[] = [
  { key: "all", label: "All", match: () => true },
  { key: "sent", label: "Sent", match: (txn) => txn.kind === "send" },
  { key: "received", label: "Received", match: (txn) => txn.kind === "receive" || txn.kind === "deposit" },
  { key: "savings", label: "Savings", match: (txn) => txn.kind === "move-in" || txn.kind === "move-out" },
];

export default function ActivityPage() {
  const { txns, contactById, live, liveLoading, liveError, retryActivity, connected } = usePay();
  const { net, select } = useNetwork();
  const [filter, setFilter] = useState<Filter>("all");

  const match = filters.find((f) => f.key === filter)!.match;
  const groups = groupByDay(txns.filter(match));

  return (
    <>
      <div className="pay-page-title">
        <h1>Activity</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Every payment, move and deposit.
        </p>
      </div>

      <div className="pay-filters" role="group" aria-label="Filter activity">
        {filters.map((f) => (
          <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
      </div>

      <section className="pay-card" style={{ paddingTop: 18 }}>
        {live && liveLoading ? (
          <div className="pay-empty" aria-live="polite">
            <p>Loading recent payments…</p>
            <span className="pay-sub">Scanning Aevum for your tUSD8 transfers.</span>
          </div>
        ) : live && liveError ? (
          <div className="pay-empty">
            <p>Could not load your payments.</p>
            <button
              type="button"
              className="pay-link"
              onClick={retryActivity}
              style={{ background: "none", border: 0, cursor: "pointer", font: "inherit" }}
            >
              Try again
            </button>
          </div>
        ) : !connected ? (
          <div className="pay-empty">
            <p>Connect your wallet to see your real tUSD8 transfers on {net.label}.</p>
            <div style={{ marginTop: 12 }}>
              <ConnectWalletButton />
            </div>
          </div>
        ) : !live ? (
          <div className="pay-empty">
            <p>Your wallet is not on {net.label}, so no payments are loaded.</p>
            <button
              type="button"
              className="pay-link"
              onClick={() => select(net.key)}
              style={{ background: "none", border: 0, cursor: "pointer", font: "inherit", marginTop: 8 }}
            >
              Switch to {net.label}
            </button>
          </div>
        ) : groups.length === 0 ? (
          <div className="pay-empty">
            <p>No recent payments for this wallet.</p>
            <span className="pay-sub">Payments you send and receive will show up in this list.</span>
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.day}>
              <div className="pay-day">{group.day}</div>
              <div className="pay-list">
                {group.items.map((txn) => (
                  <ActivityRow key={txn.id} txn={txn} contact={contactById(txn.contactId)} />
                ))}
              </div>
            </div>
          ))
        )}
      </section>

      <p className="pay-sub" style={{ textAlign: "center", fontSize: 12.5 }}>
        {live
          ? "Recent tUSD8 transfers for your connected wallet, read from Aevum. Tap a time to open the transaction on the explorer."
          : connected
            ? `Switch your wallet to ${net.label} and your real transfers will load here.`
            : "Nothing is loaded until a wallet connects — this list never shows demo rows."}
      </p>
    </>
  );
}
