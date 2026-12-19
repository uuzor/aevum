"use client";

import { txUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useAccount, useSignTypedData, useSwitchChain } from "wagmi";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { CheckIcon } from "@/components/pay/icons";
import { explain } from "@/lib/errors";
import { money, shortAddress } from "@/lib/pay/format";
import type { PaymentRequirements } from "@qday/sdk";

interface InvoiceView {
  id: string;
  amount: string;
  payTo: string;
  memo?: string;
  expiresAt: string;
  status: "open" | "paid" | "expired";
  transaction?: string;
  requirements: PaymentRequirements;
}

const transferAuthorizationTypes = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

function randomNonce(): `0x${string}` {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function PayInvoiceScreen() {
  const params = useSearchParams();
  const id = params.get("id") ?? "";
  const { address, isConnected, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { signTypedDataAsync } = useSignTypedData();

  const [invoice, setInvoice] = useState<InvoiceView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ transaction?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/invoices?id=${encodeURIComponent(id)}`);
        const data = (await res.json()) as { invoice?: InvoiceView; error?: string };
        if (cancelled) return;
        if (!res.ok || !data.invoice) throw new Error(data.error ?? "Invoice not found.");
        setInvoice(data.invoice);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Could not load this invoice.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const wrongChain = isConnected && chainId !== 44005;
  const ownInvoice = Boolean(address && invoice && address.toLowerCase() === invoice.payTo.toLowerCase());

  const pay = async () => {
    if (!invoice || !address) return;
    setBusy(true);
    setError(null);
    try {
      if (wrongChain) {
        await switchChainAsync({ chainId: 44005 });
        return;
      }
      const req = invoice.requirements;
      const domainName = typeof req.extra?.name === "string" ? req.extra.name : "tUSD8";
      const domainVersion = typeof req.extra?.version === "string" ? req.extra.version : "2";
      const now = BigInt(Math.floor(Date.now() / 1000));
      const untilExpiry = BigInt(Math.max(60, Math.floor((new Date(invoice.expiresAt).getTime() - Date.now()) / 1000)));
      const winSecs = BigInt(Math.max(60, Math.min(req.maxTimeoutSeconds || 3600, Number(untilExpiry))));
      const message = {
        from: address,
        to: req.payTo as `0x${string}`,
        value: BigInt(req.amount),
        validAfter: 0n,
        validBefore: now + winSecs,
        nonce: randomNonce(),
      };
      const signature = await signTypedDataAsync({
        domain: { name: domainName, version: domainVersion, chainId: 44005, verifyingContract: req.asset as `0x${string}` },
        types: transferAuthorizationTypes,
        primaryType: "TransferWithAuthorization",
        message,
      });

      const payload = {
        x402Version: 2,
        resource: { url: window.location.href, description: invoice.memo },
        accepted: req,
        payload: {
          authorization: {
            from: message.from,
            to: message.to,
            value: message.value.toString(),
            validAfter: message.validAfter.toString(),
            validBefore: message.validBefore.toString(),
            nonce: message.nonce,
          },
          signature,
        },
      };

      const res = await fetch("/api/invoices/settle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invoiceId: invoice.id, payload }),
      });
      const data = (await res.json()) as { ok?: boolean; transaction?: string; error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(
          data.error ??
            (data.transaction
              ? `Settlement may still be confirming. Transaction ${data.transaction}.`
              : "The facilitator rejected this payment."),
        );
      }
      setDone({ transaction: data.transaction });
      setInvoice((inv) => (inv ? { ...inv, status: "paid", transaction: data.transaction } : inv));
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <div className="pay-card" style={{ maxWidth: 456, width: "100%" }}>
        <h2 style={{ fontSize: 20, fontWeight: 600 }}>Invoice unavailable</h2>
        <p className="pay-sub" style={{ marginTop: 6 }}>{loadError}</p>
        <Link href="/request" className="pay-btn blue wide" style={{ marginTop: 16 }}>
          Create an invoice
        </Link>
      </div>
    );
  }

  if (!invoice) {
    return (
      <div className="pay-card" style={{ maxWidth: 456, width: "100%" }} aria-live="polite">
        <p className="pay-sub">Loading invoice…</p>
      </div>
    );
  }

  if (done || invoice.status === "paid") {
    return (
      <div className="pay-card" style={{ maxWidth: 456, width: "100%" }}>
        <div className="pay-receipt">
          <div className="pay-ring" aria-hidden="true">
            <span className="ok"><CheckIcon size={26} /></span>
          </div>
          <h1>Paid</h1>
          <div className="big num">{money(Number(invoice.amount))}</div>
          <p className="meta">
            tUSD8 to {shortAddress(invoice.payTo)}
            <br />
            Aevum Testnet
          </p>
          <div className="acts">
            {invoice.transaction && (
              <a href={txUrl(invoice.transaction)} target="_blank" rel="noreferrer" className="pay-btn blue wide">
                View on explorer
              </a>
            )}
            <Link href="/" className="pay-btn ghost wide">Done</Link>
          </div>
        </div>
      </div>
    );
  }

  if (invoice.status === "expired") {
    return (
      <div className="pay-card" style={{ maxWidth: 456, width: "100%" }}>
        <h2 style={{ fontSize: 20, fontWeight: 600 }}>This invoice has expired</h2>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Expired {new Date(invoice.expiresAt).toLocaleString("en-US")}. Ask for a new invoice link.
        </p>
        <Link href="/" className="pay-btn blue wide" style={{ marginTop: 16 }}>Back home</Link>
      </div>
    );
  }

  return (
    <div className="pay-card" style={{ maxWidth: 456, width: "100%" }}>
      <div className="pay-eyebrow">Invoice</div>
      <div className="pay-amt" style={{ overflow: "visible", height: "auto", marginTop: 6 }}>
        <span className="num">{money(Number(invoice.amount))}</span>
        <span className="tick">tUSD8</span>
      </div>
      {invoice.memo && <p className="pay-note" style={{ textAlign: "left", marginTop: 8 }}>{invoice.memo}</p>}

      <div className="pay-rows" style={{ marginTop: 16 }}>
        <div className="r">
          <span>To</span>
          <b className="pay-addr">{shortAddress(invoice.payTo)}</b>
        </div>
        <div className="r">
          <span>Expires</span>
          <b>
            {new Date(invoice.expiresAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })}
          </b>
        </div>
        <div className="r">
          <span>Network</span>
          <b>Aevum Testnet</b>
        </div>
        <div className="r">
          <span>Gas</span>
          <b>Sponsored on settlement</b>
        </div>
      </div>

      {ownInvoice && (
        <p className="pay-sub" style={{ marginTop: 12 }}>
          This invoice is owed to your connected wallet — anyone else with the link can pay it.
        </p>
      )}

      {!isConnected ? (
        <div style={{ marginTop: 18 }}>
          <ConnectWalletButton wide label="Connect wallet to pay" />
        </div>
      ) : (
        <button type="button" className="pay-btn blue wide" style={{ marginTop: 18 }} disabled={busy || ownInvoice} onClick={() => void pay()}>
          {busy ? "Waiting for signature…" : wrongChain ? "Switch to Aevum Testnet" : `Pay ${money(Number(invoice.amount))} tUSD8`}
        </button>
      )}

      {error && (
        <p style={{ marginTop: 12, textAlign: "center", fontSize: 12.5, color: "var(--pay-down)" }} role="alert">
          {error}
        </p>
      )}
      <p className="pay-sub" style={{ marginTop: 12, fontSize: 12, textAlign: "center" }}>
        You sign a one-time authorization. The QDay facilitator verifies it and settles on-chain — the amount can only
        be charged once, to the invoice recipient above.
      </p>
    </div>
  );
}

export default function PayInvoicePage() {
  return (
    <Suspense fallback={<div className="pay-card" style={{ width: 456, height: 360 }} aria-hidden="true" />}>
      <PayInvoiceScreen />
    </Suspense>
  );
}
