"use client";

import { useState } from "react";
import { ActivityRow } from "@/components/pay/ActivityRow";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { MoveSheet } from "@/components/pay/MoveSheet";
import { useNetwork } from "@/lib/network";
import { usePay } from "@/lib/pay/store";
import type { AccountKey } from "@/lib/pay/types";

export default function SavingsPage() {
  const { balances, txns, contactById, connected, live } = usePay();
  const { net } = useNetwork();
  const savingsConfigured = Boolean(net.vault);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<AccountKey>("main");

  const moves = txns.filter((txn) => txn.kind === "move-in" || txn.kind === "move-out").slice(0, 4);

  return (
    <>
      <div className="pay-page-title">
        <h1>Savings</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Set money aside without leaving the app.
        </p>
      </div>

      <section className="pay-card" aria-label="Savings balance">
        <div className="pay-eyebrow">Savings balance</div>
        <div className="pay-amt" style={{ overflow: "visible", height: "auto" }}>
          <span className="num">
            {balances.savings === undefined
              ? "—"
              : balances.savings.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
          <span className="tick">tUSD8</span>
        </div>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          {!connected
            ? "Connect your wallet to see your real SessionVault balance."
            : !savingsConfigured
              ? `SessionVault is not configured on ${net.label}, so there is no Savings balance to show.`
              : balances.savings === undefined
                ? `Loading your SessionVault balance from ${net.label}…`
                : "Held in SessionVault. Deposit from Main, withdraw anytime — no yield is promised."}
        </p>

        {!connected ? (
          <div style={{ marginTop: 18 }}>
            <ConnectWalletButton wide />
          </div>
        ) : (
          <div className="pay-acts">
            <button
              type="button"
              className="pay-btn blue"
              disabled={!savingsConfigured || balances.main === undefined}
              onClick={() => {
                setFrom("main");
                setOpen(true);
              }}
            >
              Move in
            </button>
            <button
              type="button"
              className="pay-btn dark"
              disabled={!savingsConfigured || balances.savings === undefined}
              onClick={() => {
                setFrom("savings");
                setOpen(true);
              }}
            >
              Move out
            </button>
          </div>
        )}
      </section>

      <section className="pay-card" aria-label="How savings works">
        <div className="pay-details" style={{ marginTop: 0, paddingTop: 0, borderTop: 0 }}>
          <div className="d-row">
            <span>Speed</span>
            <b>Instant</b>
          </div>
          <div className="d-row">
            <span>Fee</span>
            <b>Free</b>
          </div>
          <div className="d-row">
            <span>Held in</span>
            <b>{savingsConfigured ? "SessionVault (on-chain)" : "Not configured"}</b>
          </div>
        </div>
      </section>

      <section className="pay-card" aria-label="Savings activity">
        <div className="pay-sec-head">
          <h2>Savings activity</h2>
        </div>
        {moves.length === 0 ? (
          <div className="pay-empty">
            <p>{connected ? "Nothing moved yet." : "Connect a wallet to see vault deposits and withdrawals."}</p>
          </div>
        ) : (
          <div className="pay-list">
            {moves.map((txn) => (
              <ActivityRow key={txn.id} txn={txn} contact={contactById(txn.contactId)} />
            ))}
          </div>
        )}
      </section>

      <div className="pay-note-card">
        <p>
          <b>Savings is your SessionVault balance</b> — the same on-chain vault that funds agent budgets on the
          Agents page. Deposits and withdrawals settle as real tUSD8 transfers, and no yield is promised anywhere
          in the app.
          {connected && !live ? " Switch your wallet to the app network to load it." : ""}
        </p>
      </div>

      <MoveSheet open={open} onClose={() => setOpen(false)} defaultFrom={from} />
    </>
  );
}
