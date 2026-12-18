"use client";

import { StrKey } from "@stellar/stellar-sdk";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatAmount, parseAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount, useFeeStats } from "@/aevum/queries/useChain";
import { useSendPayment } from "@/aevum/queries/usePayments";
import { describeHorizonError } from "@/aevum/stellar/execute";
import { WalletError } from "@/aevum/stellar/wallet";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ArrowLeft } from "@/components/pay/icons";

type Step = "form" | "review" | "sent";

/** Seven decimals is what Stellar carries; more than that is a typo, not a request. */
const AMOUNT_SHAPE = /^\d*\.?\d{0,7}$/;

export default function SendPage() {
  const router = useRouter();
  const { adapter, address, isAuthenticated, openModal } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const fees = useFeeStats();
  const send = useSendPayment({ wallet: adapter, address });

  const [step, setStep] = useState<Step>("form");
  const [to, setTo] = useState("");
  const [raw, setRaw] = useState("");
  const [hash, setHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const destination = to.trim();
  const isAddress = StrKey.isValidEd25519PublicKey(destination);
  const isSelf = isAddress && destination === address;

  const usdc = account.data?.balances.find(
    (entry) => entry.asset !== null && entry.asset.code === net.usdc.code && entry.asset.issuer === net.usdc.issuer,
  );
  const available = usdc?.balance;

  let amount: bigint | null = null;
  try {
    amount = raw.trim() === "" ? null : parseAmount(raw);
  } catch {
    amount = null;
  }

  const tooMuch = amount !== null && available !== undefined && amount > available;
  const canReview = isAddress && !isSelf && amount !== null && amount > 0n && !tooMuch && available !== undefined;

  const fee = fees.data?.recommended;
  const explorer = `https://stellar.expert/explorer/${net.key === "mainnet" ? "public" : "testnet"}/tx/${hash ?? ""}`;

  const submit = async () => {
    if (adapter === null || amount === null) return;
    setError(null);
    try {
      const result = await send.mutateAsync({ destination, asset: net.usdc, amount });
      setHash(result.hash);
      setStep("sent");
    } catch (cause) {
      setError(
        cause instanceof WalletError && cause.code === "REJECTED"
          ? "You cancelled the signature. Nothing left your wallet."
          : describeHorizonError(cause),
      );
    }
  };

  const recipientHint = destination === ""
    ? null
    : isSelf
      ? "That is this wallet's own address."
      : isAddress
        ? null
        : "A Stellar account is 56 characters and starts with G.";

  return (
    <main className="pay-focus">
      <div className="pay-col" style={{ width: "100%", maxWidth: 460 }}>
        <button
          type="button"
          className="pay-ib"
          aria-label={step === "review" ? "Back to the form" : "Back to home"}
          style={{ width: 40, height: 40, alignSelf: "flex-start" }}
          onClick={() => {
            setError(null);
            if (step === "review") setStep("form");
            else router.push("/");
          }}
        >
          <ArrowLeft size={18} />
        </button>

        {!isAuthenticated ? (
          <section className="pay-card" aria-label="Sign in to send">
            <div className="pay-eyebrow">Send</div>
            <p className="pay-sub" style={{ marginTop: 8 }}>
              Sending moves real {net.usdc.code} from your wallet. Sign in first and your balance loads here.
            </p>
            <div className="pay-acts">
              <button type="button" className="pay-btn blue" style={{ gridColumn: "1 / -1" }} onClick={() => openModal()}>
                Sign in
              </button>
            </div>
          </section>
        ) : step === "sent" ? (
          <section className="pay-card" aria-label="Payment sent">
            <div className="pay-eyebrow">Sent</div>
            <div className="pay-amt" style={{ marginTop: 10 }}>
              <span>{amount === null ? "" : formatAmount(amount)}</span>
              <span className="tick">{net.usdc.code}</span>
            </div>
            <p className="pay-sub" style={{ marginTop: 8 }}>
              On its way to {destination.slice(0, 6)}…{destination.slice(-4)}. It is final once the ledger closes,
              which takes about five seconds.
            </p>
            {hash !== null && (
              <p className="pay-sub" style={{ marginTop: 10, wordBreak: "break-all" }}>
                <a className="pay-link" href={explorer} target="_blank" rel="noreferrer">
                  {hash.slice(0, 16)}… on stellar.expert
                </a>
              </p>
            )}
            <div className="pay-acts">
              <Link href="/" className="pay-btn blue" style={{ gridColumn: "1 / -1" }}>
                Done
              </Link>
            </div>
          </section>
        ) : step === "review" ? (
          <section className="pay-card" aria-label="Review the payment">
            <div className="pay-head">
              <h1>Review</h1>
            </div>

            <div className="pay-details">
              <div className="d-row">
                <span>To</span>
                <b style={{ wordBreak: "break-all", textAlign: "right", fontSize: 12 }}>{destination}</b>
              </div>
              <div className="d-row">
                <span>Amount</span>
                <b>
                  {amount === null ? "" : formatAmount(amount)} {net.usdc.code}
                </b>
              </div>
              <div className="d-row">
                <span>Network fee</span>
                <b>{fee === undefined ? "reading…" : `${formatAmount(fee)} XLM`}</b>
              </div>
              <div className="d-row">
                <span>Left after</span>
                <b>
                  {amount === null || available === undefined
                    ? ""
                    : `${formatAmount(available - amount)} ${net.usdc.code}`}
                </b>
              </div>
              <div className="d-row">
                <span>Network</span>
                <b>Stellar {net.label}</b>
              </div>
            </div>

            <p className="pay-flow-note" style={{ marginTop: 14 }}>
              Signing is the last step. A Stellar payment cannot be recalled, and the fee is paid in XLM.
            </p>

            <div className="pay-acts">
              <button
                type="button"
                className="pay-btn blue"
                style={{ gridColumn: "1 / -1" }}
                disabled={send.isPending}
                onClick={() => void submit()}
              >
                {send.isPending ? "Waiting for your signature…" : "Confirm and sign"}
              </button>
            </div>

            {error !== null && (
              <p className="pay-sub" style={{ marginTop: 12, color: "var(--pay-down)" }} role="alert">
                {error}
              </p>
            )}
          </section>
        ) : (
          <section className="pay-card" aria-label="Send USDC">
            <div className="pay-head">
              <h1>Send {net.usdc.code}</h1>
            </div>

            <div className="pay-field">
              <label className="pay-eyebrow" htmlFor="to">
                To
              </label>
              <input
                id="to"
                className="pay-input"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                placeholder="G… Stellar address"
                spellCheck={false}
                autoCapitalize="characters"
                autoComplete="off"
                aria-describedby={recipientHint === null ? undefined : "to-hint"}
              />
              {recipientHint !== null && (
                <p className="pay-hint bad" id="to-hint">
                  {recipientHint}
                </p>
              )}
            </div>

            <div className="pay-entry" style={{ marginTop: 20 }}>
              <span className="sym">{net.usdc.code}</span>
              <input
                inputMode="decimal"
                value={raw}
                onChange={(event) => {
                  const next = event.target.value.replace(/,/g, "").replace(/[^0-9.]/g, "");
                  if (AMOUNT_SHAPE.test(next)) setRaw(next);
                }}
                placeholder="0.00"
                aria-label={`Amount in ${net.usdc.code}`}
              />
            </div>

            <div className={`pay-hint${tooMuch ? " bad" : ""}`}>
              {available === undefined
                ? account.isPending
                  ? "Reading your balance…"
                  : "No USDC balance to send from."
                : tooMuch
                  ? "That is more than this wallet holds."
                  : `Available ${formatAmount(available)} ${net.usdc.code}`}
            </div>

            <div className="pay-quick">
              {[5, 10, 25]
                .filter((value) => available !== undefined && BigInt(value) * 10_000_000n <= available)
                .map((value) => (
                  <button key={value} type="button" onClick={() => setRaw(String(value))}>
                    {value}
                  </button>
                ))}
              <button
                type="button"
                disabled={available === undefined || available === 0n}
                onClick={() => available !== undefined && setRaw(formatAmount(available, 7).replace(/,/g, ""))}
              >
                Max
              </button>
            </div>

            <div className="pay-acts">
              <button
                type="button"
                className="pay-btn blue"
                style={{ gridColumn: "1 / -1" }}
                disabled={!canReview}
                onClick={() => {
                  setError(null);
                  setStep("review");
                }}
              >
                Continue
              </button>
            </div>
          </section>
        )}

        <p className="pay-flow-note">
          Sending USDC on Stellar {net.label}. The recipient needs a {net.usdc.code} trustline; the fee is XLM.
        </p>
      </div>
    </main>
  );
}
