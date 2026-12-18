"use client";

import Link from "next/link";
import { useState } from "react";
import { formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount } from "@/aevum/queries/useChain";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ReceiveIcon } from "./icons";
import { SendSheet } from "./SendSheet";

function Odometer({ text }: { text: string }) {
  return (
    <span className="digits" aria-hidden="true">
      {Array.from(text).map((char, index) => (
        <span className="pay-digit" key={`${index}-${char}`}>
          {char}
        </span>
      ))}
    </span>
  );
}

type CardState = "signed-out" | "loading" | "error" | "unfunded" | "no-usdc" | "ready";

/**
 * The balance is the connected Stellar account's USDC, read from Horizon. Every
 * state below is a real one — signed out, still reading, unreadable, unfunded,
 * no trustline — and none of them is filled in with a number.
 */
export function BalanceCard() {
  const { address, isAuthenticated, openModal } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const [sending, setSending] = useState(false);

  const usdc = account.data?.balances.find(
    (entry) => entry.asset !== null && entry.asset.code === net.usdc.code && entry.asset.issuer === net.usdc.issuer,
  );

  const state: CardState = !isAuthenticated
    ? "signed-out"
    : account.isPending
      ? "loading"
      : account.isError
        ? "error"
        : account.data?.exists === false
          ? "unfunded"
          : usdc === undefined
            ? "no-usdc"
            : "ready";

  const copy: Record<CardState, string | null> = {
    "signed-out": "Sign in to see your balance. Nothing here is estimated.",
    loading: "Reading your USDC balance from Stellar…",
    error: "Couldn't read this account from Horizon. That is a network problem, not an empty wallet.",
    unfunded: "This account isn't on the ledger yet. Receive USDC to activate it.",
    "no-usdc": `No ${net.usdc.code} trustline on this account yet, so it holds none.`,
    ready: null,
  };

  return (
    <section className="pay-card" aria-label="USDC balance">
      <div className="pay-bal-top">
        <div className="pay-bal-label">Balance</div>

        <div className="pay-bal-right">
          <Link href="/add" className="pay-ib" aria-label={`Receive ${net.usdc.code}`}>
            <ReceiveIcon size={17} />
          </Link>
        </div>
      </div>

      <div className="pay-view">
        <div className="pay-amt">
          <Odometer text={state === "ready" && usdc !== undefined ? formatAmount(usdc.balance) : "—"} />
          <span className="tick">{net.usdc.code}</span>
          <span className="pay-sr">
            {state === "ready" && usdc !== undefined
              ? `${formatAmount(usdc.balance)} ${net.usdc.code} on ${net.label}`
              : "No balance loaded"}
          </span>
        </div>

        {copy[state] !== null && (
          <p className="pay-sub" style={{ marginTop: 6 }} aria-live="polite">
            {copy[state]}
          </p>
        )}
      </div>

      <div className="pay-acts">
        {state === "signed-out" ? (
          <button type="button" className="pay-btn blue" style={{ gridColumn: "1 / -1" }} onClick={() => openModal()}>
            Sign in
          </button>
        ) : state === "error" ? (
          <button
            type="button"
            className="pay-btn blue"
            style={{ gridColumn: "1 / -1" }}
            onClick={() => void account.refetch()}
          >
            Try again
          </button>
        ) : (
          <>
            <button type="button" className="pay-btn blue" onClick={() => setSending(true)}>
              Send
            </button>
            <Link href="/add" className="pay-btn dark">
              Receive
            </Link>
          </>
        )}
      </div>

      <SendSheet open={sending} onClose={() => setSending(false)} />
    </section>
  );
}
