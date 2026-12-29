"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { api, ApiError } from "@/aevum/api";
import type { RampOrderView, RampUserView, SavedPayoutAccount, SellQuoteView } from "@/aevum/api/types";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import {
  useDeletePayoutAccount,
  usePayRampOrder,
  usePayoutAccounts,
  useSavePayoutAccount,
  useSellQuote,
} from "@/aevum/queries/useRamp";
import { useSession } from "@/aevum/queries/useSession";
import { signIn } from "@/aevum/stellar/auth";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { secondsUntil } from "@/aevum/pay/expiry";
import { AlertIcon, ArrowLeft, ArrowUpRight, CheckIcon, PlusIcon, TrashIcon } from "@/components/pay/icons";

/**
 * The bank payout runs on the API's ramp service, so it needs two things the
 * card does not: a session token and a Gaian user. Both are obtained here, in
 * that order, and the KYC state is read back from Gaian rather than assumed —
 * there is no webhook, so approval is only ever what the API reports.
 *
 * Once verified the payout is: amount → destination (a saved account, or one
 * typed now) → quote → sign → verify. A saved account is named by id, so the
 * account number never travels through the browser on the one-tap path.
 */

/** Gaian prices each corridor in its own currency; these are the live ones. */
const COUNTRIES: { code: string; label: string; currency: string }[] = [
  { code: "PH", label: "Philippines", currency: "PHP" },
  { code: "VN", label: "Vietnam", currency: "VND" },
  { code: "TH", label: "Thailand", currency: "THB" },
  { code: "ID", label: "Indonesia", currency: "IDR" },
  { code: "BR", label: "Brazil", currency: "BRL" },
  { code: "AR", label: "Argentina", currency: "ARS" },
  { code: "PE", label: "Peru", currency: "PEN" },
  { code: "CO", label: "Colombia", currency: "COP" },
];

const trim = (value: string | undefined | null) => {
  if (value === undefined || value === null) return "—";
  return value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
};

export default function BankPage() {
  const { adapter, isAuthenticated, openModal } = useCavosAdapter();
  const session = useSession();
  const net = networkConfig(useStellarNetwork());

  const [user, setUser] = useState<RampUserView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accounts = usePayoutAccounts();
  const saveAccount = useSavePayoutAccount();
  const removeAccount = useDeletePayoutAccount();
  const sellQuote = useSellQuote();
  const payOrder = usePayRampOrder(adapter);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const [country, setCountry] = useState("PH");
  const [bankCode, setBankCode] = useState("010530000");
  const [accountNumber, setAccountNumber] = useState("");
  const [keep, setKeep] = useState(true);
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<SellQuoteView | null>(null);
  const [order, setOrder] = useState<RampOrderView | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [left, setLeft] = useState<number | null>(null);

  const explain = (cause: unknown) =>
    cause instanceof ApiError || cause instanceof Error ? cause.message : "Something went wrong";

  const saved = accounts.data ?? [];
  const defaultAccount = useMemo(
    () =>
      saved.find((account) => account.id === selectedId) ??
      saved.find((account) => account.isDefault) ??
      saved[0] ??
      null,
    [saved, selectedId],
  );

  // First visit after signing in: reuse the KYC state the API already holds
  // instead of asking Gaian to create a second identity.
  useEffect(() => {
    if (!isAuthenticated || session === null || user !== null) return;
    let cancelled = false;
    void (async () => {
      try {
        const { user: existing } = await api.ramp.ensureUser();
        if (!cancelled) setUser(existing);
      } catch (cause) {
        if (!cancelled) setError(explain(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, session, user]);

  useEffect(() => {
    if (quote?.expiresAt === undefined) {
      setLeft(null);
      return;
    }
    setLeft(secondsUntil(quote.expiresAt));
    const timer = setInterval(() => setLeft(secondsUntil(quote.expiresAt)), 1000);
    return () => clearInterval(timer);
  }, [quote]);

  const expired = left !== null && left <= 0;
  const currency = COUNTRIES.find((entry) => entry.code === country)?.currency ?? "";

  const start = async () => {
    if (adapter === null) {
      openModal();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (session === null) await signIn(adapter);
      const { user: created } = await api.ramp.ensureUser();
      setUser(created);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    if (user === null) return;
    setBusy(true);
    setError(null);
    try {
      const { kycUrl } = await api.ramp.kycLink(user.id);
      window.location.assign(kycUrl);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  };

  const quotePayout = async () => {
    setError(null);
    setBusy(true);
    try {
      const fiat = Number(amount);
      if (!Number.isFinite(fiat) || fiat <= 0) throw new Error("Enter the amount to deliver, above zero.");

      const typing = manual || saved.length === 0;
      let payoutAccountId = typing ? undefined : (defaultAccount?.id ?? undefined);

      if (typing) {
        if (accountNumber.trim().length < 4) throw new Error("Enter the account number to pay out to.");
        if (keep) {
          const { account } = await saveAccount.mutateAsync({
            country,
            bankCode: bankCode.trim(),
            accountNumber: accountNumber.trim(),
            isDefault: saved.length === 0,
          });
          setSelectedId(account.id);
          setManual(false);
          setAccountNumber("");
          payoutAccountId = account.id;
        }
      }

      const quoted = await sellQuote.mutateAsync(
        payoutAccountId === undefined
          ? { country, bankCode: bankCode.trim(), accountNumber: accountNumber.trim(), amount: fiat }
          : { payoutAccountId, amount: fiat },
      );
      setQuote(quoted);
      setOrder(null);
      setHash(null);
    } catch (cause) {
      setQuote(null);
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  };

  const pay = async () => {
    if (quote === null) return;
    setError(null);
    setBusy(true);
    try {
      const result = await payOrder.mutateAsync({ quote, horizonUrl: net.horizonUrl });
      setOrder(result.order);
      setHash(result.submitted.hash);
    } catch (cause) {
      const message = explain(cause);
      setError(
        /reject|cancel|declin/i.test(message)
          ? "The signature was cancelled. Nothing left your wallet."
          : message,
      );
    } finally {
      setBusy(false);
    }
  };

  const forget = async (account: SavedPayoutAccount) => {
    setError(null);
    try {
      await removeAccount.mutateAsync(account.id);
      if (selectedId === account.id) setSelectedId(null);
    } catch (cause) {
      setError(explain(cause));
    }
  };

  const explorer = `https://stellar.expert/explorer/${net.key === "mainnet" ? "public" : "testnet"}/tx/${hash ?? ""}`;

  if (order !== null) {
    return (
      <main className="pay-focus">
        <section className="pay-card" aria-label="Payout sent" style={{ width: "100%", maxWidth: 460 }}>
          <div className="pay-receipt">
            <div className="pay-ring">
              <span className="ok">
                <CheckIcon size={26} />
              </span>
            </div>
            <h1>On its way</h1>
            <div className="big">
              {trim(order.fiatAmount)} {order.fiatCurrency}
            </div>
            <p className="meta">
              to {order.payout?.beneficiaryName ?? "the saved account"} · {order.payout?.accountNumber ?? ""}
            </p>

            <div className="pay-rows">
              <div className="r">
                Paid{" "}
                <b>
                  {trim(order.settlementAmount)} {order.settlementCurrency}
                </b>
              </div>
              <div className="r">
                Status <b>{order.statusLabel ?? String(order.status)}</b>
              </div>
              <div className="r">
                Transaction{" "}
                <b>
                  {hash === null ? (
                    "—"
                  ) : (
                    <a href={explorer} target="_blank" rel="noreferrer">
                      {hash.slice(0, 8)}… <ArrowUpRight size={13} />
                    </a>
                  )}
                </b>
              </div>
            </div>

            <div className="pay-receipt acts">
              <Link className="pay-btn ghost" href="/activity">
                View activity
              </Link>
              <button
                type="button"
                className="pay-btn blue"
                onClick={() => {
                  setOrder(null);
                  setQuote(null);
                  setAmount("");
                }}
              >
                Send again
              </button>
            </div>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="pay-focus">
      <div className="pay-col" style={{ width: "100%", maxWidth: 460 }}>
        <Link
          href="/"
          className="pay-ib"
          aria-label="Back to home"
          style={{ width: 40, height: 40, alignSelf: "flex-start" }}
        >
          <ArrowLeft size={18} />
        </Link>

        <div className="pay-page-title">
          <h1>Send to bank</h1>
          <p className="pay-sub" style={{ marginTop: 6 }}>
            USDC leaves your Stellar wallet; the recipient is paid in local currency by Gaian.
          </p>
        </div>

        <section className="pay-card" aria-label="Bank payout">
          {!isAuthenticated ? (
            <>
              <div className="pay-eyebrow">Step 1 of 2</div>
              <p className="pay-sub" style={{ marginTop: 8 }}>
                A payout is tied to your account, so sign in with your wallet first.
              </p>
              <div className="pay-acts">
                <button
                  type="button"
                  className="pay-btn blue"
                  style={{ gridColumn: "1 / -1" }}
                  onClick={() => openModal()}
                >
                  Sign in
                </button>
              </div>
            </>
          ) : user === null ? (
            <>
              <div className="pay-eyebrow">Step 1 of 2</div>
              <p className="pay-sub" style={{ marginTop: 8 }}>
                Gaian has to know who is being paid out before it will quote. This creates your payout account; it
                asks for nothing you have not already given to sign in.
              </p>
              <div className="pay-acts">
                <button
                  type="button"
                  className="pay-btn blue"
                  style={{ gridColumn: "1 / -1" }}
                  disabled={busy}
                  onClick={() => void start()}
                >
                  {busy ? "Opening…" : "Continue"}
                </button>
              </div>
            </>
          ) : !user.kycApproved ? (
            <>
              <div className="pay-eyebrow">Step 2 of 2</div>
              <p className="pay-sub" style={{ marginTop: 8 }}>
                Identity check: {user.kycStatus.replaceAll("_", " ").toLowerCase()}. Gaian will not quote a payout
                until it is approved. Verification runs in Didit and comes back to this page.
              </p>
              <div className="pay-acts">
                <button
                  type="button"
                  className="pay-btn blue"
                  style={{ gridColumn: "1 / -1" }}
                  disabled={busy}
                  onClick={() => void verify()}
                >
                  {busy ? "Opening…" : "Verify identity"}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="pay-eyebrow">Verified · payout</div>

              <label className="pay-field" style={{ marginTop: 14 }}>
                <span className="scan-label">Amount to deliver ({currency})</span>
                <input
                  className="pay-input"
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder={currency === "VND" ? "500000" : "1500"}
                  autoComplete="off"
                />
              </label>

              <div style={{ marginTop: 18 }}>
                <span className="scan-label">Pay to</span>
                <div className="pay-chips" style={{ marginTop: 8 }}>
                  {saved.map((account) => (
                    <button
                      key={account.id}
                      type="button"
                      className="pay-chip"
                      aria-pressed={!manual && defaultAccount?.id === account.id}
                      onClick={() => {
                        setSelectedId(account.id);
                        setManual(false);
                      }}
                    >
                      {account.beneficiaryName ?? "Saved account"}
                      <b>{account.accountNumberMasked}</b>
                    </button>
                  ))}
                  <button
                    type="button"
                    className="pay-chip"
                    aria-pressed={manual || saved.length === 0}
                    onClick={() => setManual(true)}
                  >
                    <PlusIcon size={14} /> Another account
                  </button>
                </div>
              </div>

              {manual || saved.length === 0 ? (
                <div style={{ marginTop: 14, display: "grid", gap: 12 }}>
                  <label className="pay-field">
                    <span className="scan-label">Country</span>
                    <select
                      className="pay-input"
                      value={country}
                      onChange={(event) => setCountry(event.target.value)}
                    >
                      {COUNTRIES.map((entry) => (
                        <option key={entry.code} value={entry.code}>
                          {entry.label} · {entry.currency}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="pay-field">
                    <span className="scan-label">Bank BIN</span>
                    <input
                      className="pay-input"
                      value={bankCode}
                      onChange={(event) => setBankCode(event.target.value.replace(/[^0-9A-Za-z]/g, ""))}
                      placeholder="010530000"
                      autoComplete="off"
                    />
                  </label>

                  <label className="pay-field">
                    <span className="scan-label">Account number</span>
                    <input
                      className="pay-input"
                      inputMode="numeric"
                      value={accountNumber}
                      onChange={(event) => setAccountNumber(event.target.value.replace(/[^0-9]/g, ""))}
                      placeholder="0123456789"
                      autoComplete="off"
                    />
                  </label>

                  <label className="scan-check">
                    <input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
                    <span>Save this account for one-tap payouts</span>
                  </label>
                </div>
              ) : null}

              {quote === null ? (
                <div className="pay-acts" style={{ marginTop: 16 }}>
                  <button
                    type="button"
                    className="pay-btn blue"
                    style={{ gridColumn: "1 / -1" }}
                    disabled={busy}
                    onClick={() => void quotePayout()}
                  >
                    {busy ? "Quoting…" : "Get the rate"}
                  </button>
                </div>
              ) : (
                <>
                  <div className="pay-details" style={{ marginTop: 16 }}>
                    <div className="d-row">
                      <span>Recipient gets</span>
                      <b>
                        {trim(quote.fiatAmount)} {quote.fiatCurrency}
                      </b>
                    </div>
                    <div className="d-row">
                      <span>You pay</span>
                      <b>
                        {trim(quote.settlementAmount)} {quote.settlementCurrency}
                      </b>
                    </div>
                    <div className="d-row">
                      <span>Beneficiary</span>
                      <b>{quote.payout.beneficiaryName ?? `•••• ${quote.payout.accountNumber.slice(-4)}`}</b>
                    </div>
                    <div className="d-row">
                      <span>Rate</span>
                      <b>{quote.exchangeRate}</b>
                    </div>
                    <div className="d-row">
                      <span>Rate holds</span>
                      <b>{left === null ? "—" : expired ? "expired" : `${left}s`}</b>
                    </div>
                  </div>

                  {expired ? (
                    <div className="swap-warn" role="alert" style={{ marginTop: 12 }}>
                      <AlertIcon size={16} />
                      <span>The rate expired. Quote again so the amount you sign is the amount quoted.</span>
                    </div>
                  ) : null}

                  <div className="pay-acts" style={{ marginTop: 14 }}>
                    <button
                      type="button"
                      className="pay-btn ghost"
                      disabled={busy}
                      onClick={() => void quotePayout()}
                    >
                      Re-quote
                    </button>
                    <button
                      type="button"
                      className="pay-btn blue"
                      disabled={busy || expired}
                      onClick={() => void pay()}
                    >
                      {busy ? "Sending…" : "Sign and send"}
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {error !== null ? (
            <p className="pay-sub" style={{ marginTop: 12, color: "var(--pay-down)" }} role="alert">
              {error}
            </p>
          ) : null}
        </section>

        {saved.length > 0 ? (
          <section className="pay-card" aria-label="Saved accounts" style={{ marginTop: 14 }}>
            <div className="pay-eyebrow">Saved accounts</div>
            <div className="pay-rows" style={{ marginTop: 10 }}>
              {saved.map((account) => (
                <div className="r" key={account.id}>
                  <span>
                    {account.beneficiaryName ?? "Beneficiary"} · {account.accountNumberMasked}
                    {account.isDefault ? " · default" : ""}
                  </span>
                  <b>
                    <button
                      type="button"
                      className="pay-ib sm"
                      aria-label="Forget this account"
                      onClick={() => void forget(account)}
                    >
                      <TrashIcon size={15} />
                    </button>
                  </b>
                </div>
              ))}
            </div>
            <p className="pay-hint" style={{ marginTop: 8 }}>
              Accounts are kept on the API, not in this browser. Manage them in{" "}
              <Link href="/settings">Settings</Link>.
            </p>
          </section>
        ) : null}

        <p className="pay-flow-note">
          Payouts are live in Vietnam, the Philippines, Thailand, Indonesia, Brazil, Argentina, Peru and Colombia.
          The rate is locked for 120 seconds once quoted.
        </p>
      </div>
    </main>
  );
}
