"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { isAddress } from "viem";
import { Avatar } from "@/components/pay/Avatar";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { ArrowLeft } from "@/components/pay/icons";
import { money, shortAddress } from "@/lib/pay/format";
import { usePay } from "@/lib/pay/store";

function AmountScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const { contacts, balances, live, connected } = usePay();
  const [raw, setRaw] = useState("");
  const [note, setNote] = useState("");

  const to = params.get("to") ?? "";
  const handleParam = params.get("handle") ?? "";
  const handle = handleParam ? `@${handleParam.replace(/^@+/, "").toLowerCase()}` : "";
  const contact = contacts.find((c) => c.id === to);
  const address = contact?.address ?? (isAddress(to) ? to : "");
  const name = contact?.name ?? (handle || (address ? shortAddress(address) : ""));

  const available = balances.main ?? 0;
  const amount = Number.parseFloat(raw);
  const tooMuch = Number.isFinite(amount) && amount > available;
  const valid = Number.isFinite(amount) && amount > 0 && !tooMuch;

  if (!address) {
    return (
      <div className="pay-card">
        <h2 style={{ fontSize: 19, fontWeight: 600 }}>Choose a recipient first</h2>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          We could not match that recipient.
        </p>
        <Link href="/send" className="pay-btn blue wide" style={{ marginTop: 16 }}>
          Back to recipients
        </Link>
      </div>
    );
  }

  if (!connected) {
    return (
      <div className="pay-card">
        <h2 style={{ fontSize: 19, fontWeight: 600 }}>Connect your wallet to send</h2>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Sending moves real tUSD8 from your wallet to {name} ({shortAddress(address)}). There is no demo send —
          connect first and your available balance loads here.
        </p>
        <div style={{ marginTop: 16 }}>
          <ConnectWalletButton wide label="Connect wallet to send" />
        </div>
        <Link href="/send" className="pay-btn ghost wide" style={{ marginTop: 12 }}>
          Back to recipients
        </Link>
      </div>
    );
  }

  return (
    <>
      <div className="pay-head">
        <Link href="/send" className="pay-back" aria-label="Back to recipients">
          <ArrowLeft size={19} />
        </Link>
        <h1>Send tUSD8</h1>
      </div>

      <section className="pay-card" aria-label="Amount">
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 18 }}>
          <Avatar contact={contact} name={name} hue={contact?.hue ?? 218} size={38} />
          <div style={{ minWidth: 0 }}>
            <div className="pay-eyebrow">To</div>
            <div style={{ fontSize: 15, fontWeight: 600, letterSpacing: "-0.01em" }}>{name}</div>
          </div>
          <span className="pay-addr" style={{ marginLeft: "auto" }}>
            {handle || contact?.handle || shortAddress(address)}
          </span>
        </div>

        <div className="pay-entry">
          <span className="sym">tUSD8</span>
          <input
            inputMode="decimal"
            value={raw}
            onChange={(event) => {
              const next = event.target.value.replace(/,/g, "").replace(/[^0-9.]/g, "");
              if (/^\d*\.?\d{0,2}$/.test(next)) setRaw(next);
            }}
            placeholder="0.00"
            aria-label="Amount in tUSD8"
            autoFocus
          />
        </div>
        <div className={`pay-hint${tooMuch ? " bad" : ""}`}>
          {balances.main === undefined ? "Loading your balance…" : tooMuch ? "You don't have enough tUSD8." : `Available ${money(available)}`}
        </div>

        <div className="pay-quick">
          {[5, 10, 25]
            .filter((value) => value <= available)
            .map((value) => (
              <button key={value} type="button" onClick={() => setRaw(String(value))}>
                {value}
              </button>
            ))}
          <button type="button" onClick={() => setRaw(String(available))}>
            Max
          </button>
        </div>

        <div className="pay-field" style={{ marginTop: 20 }}>
          <label className="pay-eyebrow" htmlFor="note">
            Note · optional
          </label>
          <input
            id="note"
            className="pay-input"
            value={note}
            maxLength={80}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Concert tickets"
          />
        </div>

        <div className="pay-details">
          <div className="d-row">
            <span>Fee</span>
            <b>{live ? "Network gas (tQDAY)" : "Free"}</b>
          </div>
          <div className="d-row">
            <span>Arrives</span>
            <b>{live ? "Once included in a block" : "Instant"}</b>
          </div>
          <div className="d-row">
            <span>Network</span>
            <b>Aevum Testnet</b>
          </div>
        </div>

        <button
          type="button"
          className="pay-btn blue wide"
          style={{ marginTop: 18 }}
          disabled={!valid}
          onClick={() =>
            router.push(
              `/send/review?to=${encodeURIComponent(to)}&amount=${amount.toFixed(2)}&note=${encodeURIComponent(note.trim())}${
                handleParam ? `&handle=${encodeURIComponent(handleParam)}` : ""
              }`,
            )
          }
        >
          Review payment
        </button>

        {tooMuch && (
          <p className="pay-sub" style={{ marginTop: 10, fontSize: 12.5, textAlign: "center" }}>
            Short by {money(amount - available)}. You can{" "}
            <Link href="/add" style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>
              add money
            </Link>
            .
          </p>
        )}
      </section>
    </>
  );
}

export default function AmountPage() {
  return (
    <Suspense fallback={<div className="pay-card" style={{ height: 320 }} aria-hidden="true" />}>
      <AmountScreen />
    </Suspense>
  );
}
