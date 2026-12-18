"use client";

import Link from "next/link";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount, usePaymentHistory } from "@/aevum/queries/useChain";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ConnectWalletButton } from "./ConnectWalletButton";
import { HistoryRow } from "./HistoryRow";

export function RecentActivity({ limit = 4 }: { limit?: number }) {
  const { address, isAuthenticated } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const history = usePaymentHistory(isAuthenticated ? address : null);
  const items = (history.data?.pages[0]?.entries ?? []).slice(0, limit);

  return (
    <section className="pay-card" aria-label="Recent activity">
      <div className="pay-sec-head">
        <h2>Recent</h2>
        <Link href="/activity">See all</Link>
      </div>
      {!isAuthenticated ? (
        <div className="pay-empty">
          <p>Sign in to see your recent payments.</p>
          <div style={{ marginTop: 12 }}>
            <ConnectWalletButton />
          </div>
        </div>
      ) : account.isPending || history.isPending ? (
        <div className="pay-empty" aria-live="polite">
          <p>Reading your payments from Horizon…</p>
        </div>
      ) : account.data?.exists === false ? (
        <div className="pay-empty">
          <p>This account isn't on the ledger yet.</p>
          <Link href="/receive" className="pay-link">
            Receive XLM to activate it
          </Link>
        </div>
      ) : history.isError ? (
        <div className="pay-empty">
          <p>Could not load recent payments.</p>
          <button
            type="button"
            className="pay-link"
            onClick={() => void history.refetch()}
            style={{ background: "none", border: 0, cursor: "pointer", font: "inherit", marginTop: 8 }}
          >
            Try again
          </button>
        </div>
      ) : items.length === 0 ? (
        <div className="pay-empty">
          <p>No payments for this address yet.</p>
          <Link href="/send" className="pay-link">
            Send {net.usdc.code}
          </Link>
        </div>
      ) : (
        <div className="pay-list">
          {items.map((entry) => (
            <HistoryRow key={entry.id} entry={entry} self={address} />
          ))}
        </div>
      )}
    </section>
  );
}
