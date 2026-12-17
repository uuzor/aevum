"use client";

import Link from "next/link";
import { useNetwork } from "@/lib/network";
import { usePay } from "@/lib/pay/store";
import { ActivityRow } from "./ActivityRow";
import { ConnectWalletButton } from "./ConnectWalletButton";

export function RecentActivity({ limit = 4 }: { limit?: number }) {
  const { txns, contactById, live, liveLoading, liveError, retryActivity, connected } = usePay();
  const { net, select } = useNetwork();
  const items = txns.slice(0, limit);

  return (
    <section className="pay-card" aria-label="Recent activity">
      <div className="pay-sec-head">
        <h2>Recent</h2>
        <Link href="/activity">See all</Link>
      </div>
      {live && liveLoading ? (
        <div className="pay-empty" aria-live="polite">
          <p>Loading recent payments…</p>
          <span className="pay-sub">Reading your tUSD8 transfers from Aevum.</span>
        </div>
      ) : live && liveError ? (
        <div className="pay-empty">
          <p>Could not load recent payments.</p>
          <button type="button" className="pay-link" onClick={retryActivity} style={{ background: "none", border: 0, cursor: "pointer", font: "inherit" }}>
            Try again
          </button>
        </div>
      ) : !connected ? (
        <div className="pay-empty">
          <p>Connect your wallet to see your recent tUSD8 payments.</p>
          <div style={{ marginTop: 12 }}>
            <ConnectWalletButton />
          </div>
        </div>
      ) : !live ? (
        <div className="pay-empty">
          <p>Your wallet is not on {net.label}.</p>
          <button
            type="button"
            className="pay-link"
            onClick={() => select(net.key)}
            style={{ background: "none", border: 0, cursor: "pointer", font: "inherit", marginTop: 8 }}
          >
            Switch to {net.label}
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="pay-empty">
          <p>No recent payments for this wallet yet.</p>
          <Link href="/send" className="pay-link">
            Send tUSD8
          </Link>
        </div>
      ) : (
        <div className="pay-list">
          {items.map((txn) => (
            <ActivityRow key={txn.id} txn={txn} contact={contactById(txn.contactId)} />
          ))}
        </div>
      )}
    </section>
  );
}
