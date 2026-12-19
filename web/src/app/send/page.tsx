"use client";

import { StrKey } from "@stellar/stellar-sdk";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { formatAmount, parseAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount, useFeeStats } from "@/aevum/queries/useChain";
import { useSendPayment } from "@/aevum/queries/usePayments";
import { MIN_ACCOUNT_BALANCE, nativeReserve, type AssetRef } from "@/aevum/stellar/account";
import { describeHorizonError } from "@/aevum/stellar/execute";
import { WalletError } from "@/aevum/stellar/wallet";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ArrowLeft } from "@/components/pay/icons";

type Step = "token" | "address" | "amount" | "review" | "sent";

interface Token {
  key: string;
  asset: AssetRef | null;
  code: string;
  issuer: string | null;
  balance: bigint;
}

/** Seven decimals is what Stellar carries; more than that is a typo, not a request. */
const AMOUNT_SHAPE = /^\d*\.?\d{0,7}$/;
const STEP_LABEL: Record<"token" | "address" | "amount", string> = {
  token: "Step 1 of 3 · Token",
  address: "Step 2 of 3 · Recipient",
  amount: "Step 3 of 3 · Amount",
};

export default function SendPage() {
  const router = useRouter();
  const { adapter, address, isAuthenticated, openModal } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const fees = useFeeStats();
  const send = useSendPayment({ wallet: adapter, address });

  const [step, setStep] = useState<Step>("token");
  const [tokenKey, setTokenKey] = useState<string | null>(null);
  const [to, setTo] = useState("");
  const [raw, setRaw] = useState("");
  const [hash, setHash] = useState<string | null>(null);
  const [created, setCreated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [memo, setMemo] = useState<string | null>(null);

  // A scanned SEP-7 request or address arrives here as query parameters. Read
  // them on mount rather than through `useSearchParams`, because this page has
  // no Suspense boundary and a code that only exists on the client is not worth
  // a static-render bailout. The token still has to be chosen, so `step` stays.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const to = (params.get("to") ?? "").trim();
    const amountText = (params.get("amount") ?? "").trim();
    const memoText = (params.get("memo") ?? "").trim();
    if (StrKey.isValidEd25519PublicKey(to)) setTo(to);
    if (AMOUNT_SHAPE.test(amountText) && amountText !== "") setRaw(amountText);
    if (memoText !== "") setMemo(memoText.slice(0, 28));
  }, []);

  // The list is what the account actually holds: native plus every trustline.
  const tokens = useMemo<Token[]>(() => {
    const rank = (token: Token) =>
      token.asset === null ? 1 : token.code === net.usdc.code && token.issuer === net.usdc.issuer ? 0 : 2;
    return (account.data?.balances ?? [])
      .map((entry) => ({
        key: entry.asset === null ? "native" : `${entry.asset.code}:${entry.asset.issuer}`,
        asset: entry.asset,
        code: entry.asset?.code ?? "XLM",
        issuer: entry.asset?.issuer ?? null,
        balance: entry.balance,
      }))
      .sort((left, right) => rank(left) - rank(right) || left.code.localeCompare(right.code));
  }, [account.data, net.usdc.code, net.usdc.issuer]);

  const token = tokens.find((entry) => entry.key === tokenKey) ?? null;
  const fee = fees.data?.recommended;

  // Native XLM has to keep the reserve and the fee behind it; a trustline asset does not.
  const spendable =
    token === null
      ? undefined
      : token.asset === null
        ? (() => {
            const held = token.balance - nativeReserve(account.data?.subentryCount ?? 0) - (fee ?? 0n);
            return held > 0n ? held : 0n;
          })()
        : token.balance;

  const destination = to.trim();
  const isAddress = StrKey.isValidEd25519PublicKey(destination);
  const isSelf = isAddress && destination === address;

  // An address that is not on the ledger cannot be paid: it has to be created
  // with XLM first. Asking Horizon now is what turns that into copy instead of a
  // signed transaction the network rejects with `op_no_destination`.
  const destinationAccount = useAccount(isAddress && !isSelf ? destination : null);
  const destinationUnfunded = isAddress && destinationAccount.data?.exists === false;

  let amount: bigint | null = null;
  try {
    amount = raw.trim() === "" ? null : parseAmount(raw);
  } catch {
    amount = null;
  }

  const tooMuch = amount !== null && spendable !== undefined && amount > spendable;
  const createsAccount = destinationUnfunded && token !== null && token.asset === null;
  const cannotReceiveToken = destinationUnfunded && token !== null && token.asset !== null;
  const belowMinimum = createsAccount && amount !== null && amount > 0n && amount < MIN_ACCOUNT_BALANCE;
  const canReview =
    isAddress && !isSelf && amount !== null && amount > 0n && !tooMuch && !belowMinimum && !cannotReceiveToken;

  const explorer = `https://stellar.expert/explorer/${net.key === "mainnet" ? "public" : "testnet"}/tx/${hash ?? ""}`;

  const back = () => {
    setError(null);
    if (step === "address") setStep("token");
    else if (step === "amount") setStep("address");
    else if (step === "review") setStep("amount");
    else router.push("/");
  };

  const submit = async () => {
    if (adapter === null || amount === null || token === null) return;
    setError(null);
    try {
      const result = await send.mutateAsync({
        destination,
        asset: token.asset,
        amount,
        ...(memo === null ? {} : { memo }),
      });
      setHash(result.hash);
      setCreated(result.createdAccount);
      setStep("sent");
    } catch (cause) {
      setError(
        cause instanceof WalletError && cause.code === "REJECTED"
          ? "You cancelled the signature. Nothing left your wallet."
          : describeHorizonError(cause),
      );
    }
  };

  const recipientHint =
    destination === ""
      ? null
      : isSelf
        ? "That is this wallet's own address."
        : isAddress
          ? null
          : "A Stellar account is 56 characters and starts with G.";

  const stepLabel = step === "token" || step === "address" || step === "amount" ? STEP_LABEL[step] : null;

  return (
    <main className="pay-focus">
      <div className="pay-col" style={{ width: "100%", maxWidth: 460 }}>
        <button
          type="button"
          className="pay-ib"
          aria-label={step === "review" ? "Back to the amount" : step === "token" ? "Back to home" : "Back"}
          style={{ width: 40, height: 40, alignSelf: "flex-start" }}
          onClick={back}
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
        ) : step === "token" ? (
          <section className="pay-card" aria-label="Choose a token">
            <div className="pay-head">
              <h1>Send</h1>
            </div>
            <div className="pay-eyebrow" style={{ marginBottom: 6 }}>
              {stepLabel}
            </div>

            {account.isPending ? (
              <p className="pay-sub">Reading your tokens from Stellar…</p>
            ) : account.isError ? (
              <p className="pay-sub" role="alert">
                Couldn't read this account from Horizon. That is a network problem, not an empty wallet.
              </p>
            ) : tokens.length === 0 ? (
              <p className="pay-sub">
                This account isn't on the ledger yet, so it holds nothing to send. Receive {net.usdc.code} to
                activate it.
              </p>
            ) : (
              <div className="pay-list">
                {tokens.map((entry) => (
                  <button
                    key={entry.key}
                    type="button"
                    className="pay-row"
                    onClick={() => {
                      setTokenKey(entry.key);
                      setRaw("");
                      setError(null);
                      setStep("address");
                    }}
                  >
                    <div className="pay-row-main">
                      <div className="pay-row-title">{entry.code}</div>
                      <div className="pay-row-note">
                        {entry.asset === null ? "Native · pays the fee" : `Issued by ${entry.issuer?.slice(0, 6)}…${entry.issuer?.slice(-4)}`}
                      </div>
                    </div>
                    <div className="pay-row-amt">
                      <span className="a">{formatAmount(entry.balance)}</span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        ) : token === null ? (
          <section className="pay-card" aria-label="Choose a token first">
            <h1 style={{ fontSize: 19, fontWeight: 600 }}>Choose a token first</h1>
            <div className="pay-acts">
              <button type="button" className="pay-btn blue" style={{ gridColumn: "1 / -1" }} onClick={() => setStep("token")}>
                Back to tokens
              </button>
            </div>
          </section>
        ) : step === "address" ? (
          <section className="pay-card" aria-label="Recipient address">
            <div className="pay-head">
              <h1>To</h1>
            </div>
            <div className="pay-eyebrow" style={{ marginBottom: 6 }}>
              {stepLabel}
            </div>

            <div className="pay-field">
              <label className="pay-eyebrow" htmlFor="to">
                Stellar address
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
                autoFocus
                aria-describedby={recipientHint === null ? undefined : "to-hint"}
              />
              {recipientHint !== null && (
                <p className="pay-hint bad" id="to-hint">
                  {recipientHint}
                </p>
              )}
            </div>

            {destinationUnfunded && (
              <div className="pay-note-card" style={{ marginTop: 12 }}>
                <p>
                  <b>New address.</b> It is not on the ledger yet, so it has to be created before anything can
                  reach it — an XLM payment does that, and it has to start with at least 1 XLM.
                </p>
              </div>
            )}

            <div className="pay-acts">
              <button
                type="button"
                className="pay-btn blue"
                style={{ gridColumn: "1 / -1" }}
                disabled={!isAddress || isSelf}
                onClick={() => {
                  setError(null);
                  setStep("amount");
                }}
              >
                Continue
              </button>
            </div>
          </section>
        ) : step === "amount" && cannotReceiveToken && token !== null ? (
          <section className="pay-card" aria-label={`This address cannot receive ${token.code} yet`}>
            <div className="pay-eyebrow">Send · {token.code}</div>
            <h1 style={{ fontSize: 19, fontWeight: 600, letterSpacing: "-0.02em", marginTop: 4 }}>
              This address isn't on the ledger yet
            </h1>
            <p className="pay-sub" style={{ marginTop: 8 }}>
              {destination.slice(0, 6)}…{destination.slice(-4)} has to exist before it can hold {token.code}, and
              only an XLM payment can create it. Send at least 1 XLM first; {token.code} can follow once the
              account is open.
            </p>
            <div className="pay-acts">
              <button
                type="button"
                className="pay-btn blue"
                style={{ gridColumn: "1 / -1" }}
                onClick={() => {
                  const native = tokens.find((entry) => entry.asset === null);
                  if (native !== undefined) {
                    setTokenKey(native.key);
                    setRaw("");
                    setError(null);
                  }
                }}
              >
                Send XLM instead
              </button>
            </div>
            <p className="pay-flow-note" style={{ marginTop: 14 }}>
              A {token.code} payment to an address that isn't open fails on the network, and the fee is spent
              either way.
            </p>
          </section>
        ) : step === "amount" ? (
          <section className="pay-card" aria-label="Amount">
            <div className="pay-head">
              <h1>How much {token.code}?</h1>
            </div>
            <div className="pay-eyebrow" style={{ marginBottom: 6 }}>
              {stepLabel}
            </div>

            <p className="pay-row-note" style={{ marginBottom: 12 }}>
              To {destination.slice(0, 6)}…{destination.slice(-4)}
            </p>

            <div className="pay-entry">
              <span className="sym">{token.code}</span>
              <input
                inputMode="decimal"
                value={raw}
                onChange={(event) => {
                  const next = event.target.value.replace(/,/g, "").replace(/[^0-9.]/g, "");
                  if (AMOUNT_SHAPE.test(next)) setRaw(next);
                }}
                placeholder="0.00"
                autoFocus
                aria-label={`Amount in ${token.code}`}
              />
            </div>

            <div className={`pay-hint${tooMuch || belowMinimum ? " bad" : ""}`}>
              {spendable === undefined
                ? "Reading your balance…"
                : belowMinimum
                  ? "A new account has to start with at least 1 XLM."
                  : tooMuch
                    ? "That is more than this wallet can spend."
                    : `Available ${formatAmount(spendable)} ${token.code}${token.asset === null ? " after the reserve" : ""}`}
            </div>

            {createsAccount && (
              <div className="pay-note-card" style={{ marginTop: 12 }}>
                <p>
                  <b>New account.</b> This payment creates the address rather than paying it. The XLM you send
                  is its opening balance, and 1 XLM of it becomes that account's own reserve.
                </p>
              </div>
            )}

            <div className="pay-quick">
              {[5, 10, 25]
                .filter((value) => spendable !== undefined && BigInt(value) * 10_000_000n <= spendable)
                .map((value) => (
                  <button key={value} type="button" onClick={() => setRaw(String(value))}>
                    {value}
                  </button>
                ))}
              <button
                type="button"
                disabled={spendable === undefined || spendable === 0n}
                onClick={() => spendable !== undefined && setRaw(formatAmount(spendable, 7).replace(/,/g, ""))}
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
        ) : step === "sent" ? (
          <section className="pay-card" aria-label="Payment sent">
            <div className="pay-eyebrow">{created ? "Account created" : "Sent"}</div>
            <div className="pay-amt" style={{ marginTop: 10 }}>
              <span>{amount === null ? "" : formatAmount(amount)}</span>
              <span className="tick">{token.code}</span>
            </div>
            <p className="pay-sub" style={{ marginTop: 8 }}>
              {created
                ? `The account at ${destination.slice(0, 6)}…${destination.slice(-4)} is on the ledger now and holds this XLM. It can receive other tokens from here on.`
                : `On its way to ${destination.slice(0, 6)}…${destination.slice(-4)}. It is final once the ledger closes, which takes about five seconds.`}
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
        ) : (
          <section className="pay-card" aria-label="Review the payment">
            <div className="pay-head">
              <h1>Review</h1>
            </div>

            <div className="pay-details">
              <div className="d-row">
                <span>To</span>
                <b style={{ wordBreak: "break-all", textAlign: "right", fontSize: 12 }}>{destination}</b>
              </div>
              {createsAccount && (
                <div className="d-row">
                  <span>Operation</span>
                  <b>Creates the account</b>
                </div>
              )}
              <div className="d-row">
                <span>Amount</span>
                <b>
                  {amount === null ? "" : formatAmount(amount)} {token.code}
                </b>
              </div>
              <div className="d-row">
                <span>Network fee</span>
                <b>{fee === undefined ? "reading…" : `${formatAmount(fee)} XLM`}</b>
              </div>
              <div className="d-row">
                <span>Left after</span>
                <b>
                  {amount === null || spendable === undefined
                    ? ""
                    : `${formatAmount(spendable - amount)} ${token.code}`}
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
        )}

        <p className="pay-flow-note">
          Sending on Stellar {net.label}. The recipient needs a trustline for a non-native token; the fee is XLM.
        </p>
      </div>
    </main>
  );
}
