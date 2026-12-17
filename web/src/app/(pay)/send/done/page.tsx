"use client";

import { txUrl } from "@aevum-kit/aevum";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { CheckIcon } from "@/components/pay/icons";
import { money, shortAddress } from "@/lib/pay/format";
import { usePay } from "@/lib/pay/store";

function ReceiptScreen() {
  const params = useSearchParams();
  const { txns, contacts, contactById } = usePay();

  const hashParam = params.get("hash") ?? "";
  const txn =
    txns.find((item) => item.id === params.get("id")) ??
    (hashParam ? txns.find((item) => item.hash?.toLowerCase() === hashParam.toLowerCase()) : undefined);

  const to = params.get("to") ?? "";
  const addr = params.get("addr") ?? "";
  const handleParam = params.get("handle") ?? "";
  const handle = handleParam ? `@${handleParam.replace(/^@+/, "").toLowerCase()}` : "";

  const contact =
    contactById(txn?.contactId ?? to) ??
    (addr ? contacts.find((item) => item.address.toLowerCase() === addr.toLowerCase()) : undefined);
  const address = contact?.address ?? addr;
  const displayHandle = handle || contact?.handle || "";

  const amount = txn?.amount ?? Number.parseFloat(params.get("amount") ?? "");
  const note = txn?.note ?? params.get("note") ?? "";
  const hash = hashParam || txn?.hash || "";

  if (!txn && !Number.isFinite(amount)) {
    return (
      <div className="pay-card" style={{ maxWidth: 456, width: "100%" }}>
        <h2 style={{ fontSize: 20, fontWeight: 600 }}>Receipt not found</h2>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          This receipt link is incomplete. Your payment history is on the activity screen.
        </p>
        <Link href="/activity" className="pay-btn blue wide" style={{ marginTop: 16 }}>
          Go to activity
        </Link>
      </div>
    );
  }

  const when = txn ? (txn.when === "Today" ? `Today · ${txn.time}` : `${txn.when} · ${txn.time}`) : "Just now";
  const toLabel = displayHandle || contact?.name || (address ? shortAddress(address) : "recipient");

  return (
    <div className="pay-card" style={{ maxWidth: 456, width: "100%" }}>
      <div className="pay-receipt">
        <div className="pay-ring" aria-hidden="true">
          <span className="ok">
            <CheckIcon size={26} />
          </span>
        </div>

        <h1>Sent</h1>
        <div className="big num">{money(amount)}</div>
        <p className="meta">
          Paid to {toLabel}
          <br />
          {address ? `${shortAddress(address)} · ` : ""}
          {when} · Aevum Testnet
        </p>
        {note && (
          <p className="meta" style={{ marginTop: 6 }}>
            “{note}”
          </p>
        )}

        <div className="acts">
          <Link href="/" className="pay-btn blue wide">
            Done
          </Link>
          {hash && (
            <a href={txUrl(hash)} target="_blank" rel="noreferrer" className="pay-btn ghost wide">
              View on explorer
            </a>
          )}
          {contact ? (
            <Link href={`/send/amount?to=${contact.id}`} className="pay-btn ghost wide">
              Send again
            </Link>
          ) : address ? (
            <Link
              href={`/send/amount?to=${address}${handleParam ? `&handle=${encodeURIComponent(handleParam)}` : ""}`}
              className="pay-btn ghost wide"
            >
              Send again
            </Link>
          ) : null}
          <Link href="/activity" className="pay-btn ghost wide">
            View activity
          </Link>
        </div>

        <p className="pay-sub" style={{ marginTop: 18, fontSize: 12 }}>
          {hash
            ? `Signed by your wallet and confirmed on Aevum. Transaction ${shortAddress(hash)}.`
            : "No transaction hash on this receipt — nothing was sent on-chain."}
        </p>
      </div>
    </div>
  );
}

export default function DonePage() {
  return (
    <Suspense fallback={<div className="pay-card" style={{ width: 456, height: 360 }} aria-hidden="true" />}>
      <ReceiptScreen />
    </Suspense>
  );
}
