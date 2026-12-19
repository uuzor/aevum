"use client";

import { useEffect, useState } from "react";
import { isAddress } from "viem";
import { useAccount } from "wagmi";
import { CopyButton } from "@/components/pay/CopyButton";
import { ArrowRight, InfoIcon } from "@/components/pay/icons";
import { money, shortAddress } from "@/lib/pay/format";

interface InvoiceView {
  id: string;
  amount: string;
  payTo: string;
  memo?: string;
  expiresAt: string;
  status: string;
  paymentUrl: string;
}

export default function RequestPage() {
  const { address: connected, isConnected } = useAccount();
  const [raw, setRaw] = useState("");
  const [memo, setMemo] = useState("");
  const [payToInput, setPayToInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<InvoiceView | null>(null);
  const [link, setLink] = useState("");

  useEffect(() => {
    if (connected) setPayToInput(connected);
  }, [connected]);

  const amount = Number.parseFloat(raw);
  const payTo = (isConnected ? connected : payToInput.trim()) ?? "";
  const valid = Number.isFinite(amount) && amount > 0 && isAddress(payTo);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/invoices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amount: raw, memo: memo.trim(), payTo }),
      });
      const data = (await res.json()) as { invoice?: InvoiceView; error?: string };
      if (!res.ok || !data.invoice) throw new Error(data.error ?? "Could not create the invoice.");
      setInvoice(data.invoice);
      setLink(`${window.location.origin}${data.invoice.paymentUrl}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the invoice.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="pay-page-title">
        <h1>Request payment</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Create an invoice for tUSD8. Anyone with the link can pay it with their wallet.
        </p>
      </div>

      {invoice ? (
        <section className="pay-card" aria-label="Invoice created">
          <div className="pay-eyebrow">Invoice created</div>
          <div className="pay-amt" style={{ overflow: "visible", height: "auto", marginTop: 6 }}>
            <span className="num">{money(Number(invoice.amount))}</span>
            <span className="tick">tUSD8</span>
          </div>
          {invoice.memo && <p className="pay-note" style={{ textAlign: "left", marginTop: 8 }}>{invoice.memo}</p>}
          <p className="pay-sub" style={{ fontSize: 12.5, marginTop: 10 }}>
            To {shortAddress(invoice.payTo)} · expires{" "}
            {new Date(invoice.expiresAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}
          </p>

          <div
            className="pay-addr"
            style={{
              marginTop: 14,
              padding: "12px 14px",
              borderRadius: 14,
              background: "var(--pay-surface-2)",
              border: "1px solid var(--pay-line)",
              fontSize: 12.5,
              wordBreak: "break-all",
              color: "var(--pay-ink)",
            }}
          >
            {link}
          </div>

          <div className="pay-acts" style={{ gridTemplateColumns: "1fr auto", alignItems: "center" }}>
            <CopyButton value={link} label="Copy payment link" className="pay-btn dark" />
            <a className="pay-ib" href={invoice.paymentUrl} aria-label="Open the payment page">
              <ArrowRight size={18} />
            </a>
          </div>

          <button
            type="button"
            className="pay-btn ghost wide"
            style={{ marginTop: 12 }}
            onClick={() => {
              setInvoice(null);
              setRaw("");
              setMemo("");
              setLink("");
            }}
          >
            New invoice
          </button>
        </section>
      ) : (
        <section className="pay-card" aria-label="Invoice details">
          <div className="pay-entry">
            <span className="sym">tUSD8</span>
            <input
              inputMode="decimal"
              value={raw}
              onChange={(event) => {
                const next = event.target.value.replace(/,/g, "").replace(/[^0-9.]/g, "");
                if (/^\d*\.?\d{0,6}$/.test(next)) setRaw(next);
              }}
              placeholder="0.00"
              aria-label="Invoice amount in tUSD8"
              autoFocus
            />
          </div>
          <div className="pay-hint">Charged exactly once when the payer confirms.</div>

          <div className="pay-field" style={{ marginTop: 18 }}>
            <label className="pay-eyebrow" htmlFor="memo">
              Memo · optional
            </label>
            <input
              id="memo"
              className="pay-input"
              value={memo}
              maxLength={120}
              onChange={(event) => setMemo(event.target.value)}
              placeholder="Dinner, rent share, a coffee…"
            />
          </div>

          <div className="pay-field" style={{ marginTop: 14 }}>
            <label className="pay-eyebrow" htmlFor="payto">
              Paid to
            </label>
            <input
              id="payto"
              className="pay-input pay-addr"
              value={payToInput}
              disabled={isConnected}
              onChange={(event) => setPayToInput(event.target.value.trim())}
              placeholder={isConnected ? "" : "0x… wallet address"}
              style={{ fontSize: 13 }}
            />
            <div className={`pay-hint${payToInput && !valid ? " bad" : ""}`}>
              {isConnected
                ? "Your connected wallet receives this payment."
                : payToInput && !isAddress(payToInput)
                  ? "That isn't a valid wallet address yet."
                  : "Connect a wallet above, or paste the recipient address."}
            </div>
          </div>

          <button
            type="button"
            className="pay-btn blue wide"
            style={{ marginTop: 8 }}
            disabled={!valid || busy}
            onClick={() => void create()}
          >
            {busy ? "Creating…" : "Create invoice"}
          </button>

          {error && (
            <p style={{ marginTop: 12, textAlign: "center", fontSize: 12.5, color: "var(--pay-down)" }} role="alert">
              {error}
            </p>
          )}
        </section>
      )}

      <div className="pay-note-card">
        <InfoIcon size={18} />
        <p>
          <b>How invoicing works.</b> The invoice is priced as an x402 payment on Aevum Testnet (tUSD8). The payer
          signs a one-time authorization; the QDay facilitator verifies it and settles the transfer on-chain,
          sponsored gas included. Invoices created here live in this server's memory — restarting it forgets them.
        </p>
      </div>
    </>
  );
}
