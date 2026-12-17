"use client";

import Link from "next/link";
import { useState } from "react";
import { isAddress } from "viem";
import { Avatar } from "@/components/pay/Avatar";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { ArrowLeft, ArrowRight, InfoIcon, SearchIcon } from "@/components/pay/icons";
import { shortAddress } from "@/lib/pay/format";
import { usePay } from "@/lib/pay/store";
import { useHandleLookup } from "@/lib/pay/useHandleLookup";

export default function SendPage() {
  const { contacts, connected } = usePay();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const address = isAddress(query.trim()) ? query.trim() : "";
  const lookup = useHandleLookup(query);
  const typedHandle = query.trim().startsWith("@");
  const showHandle = typedHandle || lookup.state === "found";
  const handleNotice =
    lookup.state === "invalid" || lookup.state === "idle"
      ? "3–20 characters: lowercase letters, numbers and single hyphens."
      : "Check the spelling, or paste the wallet address instead.";

  const matches = needle
    ? contacts.filter(
        (contact) =>
          contact.name.toLowerCase().includes(needle) ||
          contact.handle?.toLowerCase().includes(needle) ||
          contact.address.toLowerCase().includes(needle),
      )
    : contacts;

  return (
    <>
      <div className="pay-head">
        <Link href="/" className="pay-back" aria-label="Back to home">
          <ArrowLeft size={19} />
        </Link>
        <h1>Send tUSD8</h1>
      </div>

      <div className="pay-page-title" style={{ marginBottom: 14 }}>
        <h1>Who are you paying?</h1>
      </div>

      <div className="pay-field">
        <label className="pay-eyebrow" htmlFor="recipient">
          Name or address
        </label>
        <div style={{ position: "relative" }}>
          <span style={{ position: "absolute", left: 14, top: 14, color: "var(--pay-faint)" }} aria-hidden="true">
            <SearchIcon size={18} />
          </span>
          <input
            id="recipient"
            className="pay-input"
            style={{ paddingLeft: 42 }}
            placeholder="@handle or 0x… address"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      </div>

      {address && (
        <section className="pay-card" aria-label="Send to address">
          <div className="pay-list">
            <Link href={`/send/amount?to=${address}`} className="pay-row" style={{ textDecoration: "none" }}>
              <span className="pay-av icon">
                <ArrowRight size={18} />
              </span>
              <div className="pay-row-main">
                <div className="pay-row-title">Send to this address</div>
                <div className="pay-row-note pay-addr">{shortAddress(address)}</div>
              </div>
              <span className="pay-sub" style={{ fontSize: 12 }}>
                First time
              </span>
            </Link>
          </div>
        </section>
      )}

      {showHandle && (
        <section className="pay-card" aria-label="Handle">
          <div className="pay-list">
            {lookup.state === "found" && lookup.address ? (
              <Link
                href={`/send/amount?to=${lookup.address}&handle=${encodeURIComponent(lookup.name)}`}
                className="pay-row"
                style={{ textDecoration: "none" }}
              >
                <span className="pay-av icon">
                  <ArrowRight size={18} />
                </span>
                <div className="pay-row-main">
                  <div className="pay-row-title">@{lookup.name}</div>
                  <div className="pay-row-note pay-addr">{shortAddress(lookup.address)}</div>
                </div>
                <span className="pay-sub" style={{ fontSize: 12 }}>
                  On Aevum
                </span>
              </Link>
            ) : lookup.state === "checking" ? (
              <div className="pay-row">
                <span className="pay-av icon">
                  <SearchIcon size={18} />
                </span>
                <div className="pay-row-main">
                  <div className="pay-row-title">Looking up @{lookup.name}…</div>
                  <div className="pay-row-note">Reading the AevumNames registry</div>
                </div>
              </div>
            ) : (
              <div className="pay-row">
                <span className="pay-av icon">
                  <InfoIcon size={18} />
                </span>
                <div className="pay-row-main">
                  <div className="pay-row-title">
                    {lookup.name ? `@${lookup.name} isn't claimed yet` : "Type a handle"}
                  </div>
                  <div className="pay-row-note">{handleNotice}</div>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {!connected && (
        <section className="pay-card" aria-label="Connect wallet">
          <p className="pay-sub" style={{ marginBottom: 14 }}>
            Connect your wallet to send real tUSD8. Your saved recipients and past counterparties appear here —
            there are no pre-seeded contacts.
          </p>
          <ConnectWalletButton wide label="Connect wallet to send" />
        </section>
      )}

      <section className="pay-card" aria-label="Contacts">
        <div className="pay-sec-head">
          <h2>{needle ? "Results" : "Recent"}</h2>
        </div>
        {matches.length === 0 ? (
          <div className="pay-empty">
            <p>{needle ? "No one matches." : "No recipients yet."}</p>
            <span className="pay-sub">Paste a 0x address above to send to a new wallet. People you pay are saved here for next time.</span>
          </div>
        ) : (
          <div className="pay-pick">
            {matches.map((contact) => (
              <Link key={contact.id} href={`/send/amount?to=${contact.id}`} className="pay-row" style={{ textDecoration: "none" }}>
                <Avatar contact={contact} />
                <div className="pay-row-main">
                  <div className="pay-row-title">{contact.name}</div>
                  <div className="pay-row-note">{contact.handle ?? shortAddress(contact.address)}</div>
                </div>
                <span style={{ color: "var(--pay-faint)" }}>
                  <ArrowRight size={16} />
                </span>
              </Link>
            ))}
          </div>
        )}
      </section>

      <div className="pay-note-card">
        <p>
          <b>Check the name, not just the avatar.</b> Aevum Pay shows the full address on the review screen before
          anything is signed. Sending to the wrong address cannot be undone.
        </p>
      </div>
    </>
  );
}
