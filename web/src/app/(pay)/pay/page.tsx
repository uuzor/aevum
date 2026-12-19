"use client";

/**
 * Pay a merchant QR: a VietQR or QR Ph code is quoted by Gaian into the USDC
 * this wallet sends, then signed here and verified against Horizon.
 *
 * The quote is a button, not a keystroke: every quote is a vendor call and the
 * rate is only good for 120 seconds, so the screen counts down and re-quotes
 * rather than letting a stale number reach a signature.
 */
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";

import { api, ApiError } from "@/aevum/api";
import type { OnRampQuote, RampOrderView, RampUserView } from "@/aevum/api/types";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useOnRampQuote, usePayRampOrder } from "@/aevum/queries/useRamp";
import { useSession } from "@/aevum/queries/useSession";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { secondsUntil } from "@/aevum/pay/expiry";
import { AlertIcon, ArrowLeft, ArrowUpRight, CheckIcon, ScanIcon } from "@/components/pay/icons";

const trim = (value: string | number | undefined | null) => {
  if (value === undefined || value === null) return "—";
  const text = String(value);
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
};

export default function PayMerchantPage() {
  return (
    <Suspense fallback={null}>
      <PayMerchant />
    </Suspense>
  );
}

function PayMerchant() {
  const params = useSearchParams();
  const router = useRouter();
  const net = networkConfig(useStellarNetwork());
  const { adapter, isAuthenticated, openModal } = useCavosAdapter();
  const session = useSession();

  const qrString = (params.get("qr") ?? "").trim();

  const [user, setUser] = useState<RampUserView | null>(null);
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<OnRampQuote | null>(null);
  const [order, setOrder] = useState<RampOrderView | null>(null);
  const [hash, setHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState<number | null>(null);

  const quoting = useOnRampQuote();
  const paying = usePayRampOrder(adapter);

  const explain = (cause: unknown) => (cause instanceof Error ? cause.message : "Something went wrong");

  // Identity first: Gaian quotes per user, so a session and a ramp user must
  // exist before a rate can exist.
  useEffect(() => {
    if (!isAuthenticated || session === null || qrString === "") return;
    let cancelled = false;
    void (async () => {
      try {
        const { user: created } = await api.ramp.ensureUser();
        if (!cancelled) setUser(created);
      } catch (cause) {
        if (!cancelled) setError(explain(cause));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, session, qrString]);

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

  const fiatLine = useMemo(() => {
    if (quote === null) return "—";
    return `${trim(quote.fiatAmount)} ${quote.fiatCurrency ?? ""}`.trim();
  }, [quote]);

  // The vendor decodes the code and names the beneficiary. Showing that name is
  // the only defence a payer has against a swapped or mistyped code.
  const merchant = quote?.qrInfo ?? null;
  const merchantName = merchant?.beneficiaryName ?? merchant?.detailedQrInfo?.recipientName ?? null;
  const merchantBank = merchant?.detailedQrInfo?.bankName ?? null;
  const merchantAccount =
    merchant?.accountNumber === undefined ? null : `•••• ${merchant.accountNumber.slice(-4)}`;

  const startQuote = async () => {
    setError(null);
    setBusy(true);
    try {
      const parsed = amount.trim() === "" ? undefined : Number(amount);
      if (parsed !== undefined && (!Number.isFinite(parsed) || parsed <= 0)) {
        throw new Error("Enter an amount above zero, or leave it empty to use the code's own.");
      }
      const quoted = await quoting.mutateAsync(
        parsed === undefined ? { qrString } : { qrString, amount: parsed },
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
      const result = await paying.mutateAsync({ quote, horizonUrl: net.horizonUrl });
      setOrder(result.order);
      setHash(result.submitted.hash);
    } catch (cause) {
      const message = cause instanceof ApiError ? cause.message : explain(cause);
      setError(
        /reject|cancel|declin/i.test(message)
          ? "The signature was cancelled. Nothing left your wallet."
          : message,
      );
    } finally {
      setBusy(false);
    }
  };

  const explorer = `https://stellar.expert/explorer/${net.key === "mainnet" ? "public" : "testnet"}/tx/${hash ?? ""}`;

  if (qrString === "") {
    return (
      <main className="pay-focus">
        <section className="pay-card" aria-label="No code" style={{ width: "100%", maxWidth: 460 }}>
          <div className="pay-eyebrow">Nothing to pay</div>
          <p className="pay-sub" style={{ marginTop: 8 }}>
            Open the scanner and capture the merchant&apos;s QR first.
          </p>
          <div className="pay-acts">
            <Link href="/" className="pay-btn blue" style={{ gridColumn: "1 / -1" }}>
              Back to home
            </Link>
          </div>
        </section>
      </main>
    );
  }

  if (order !== null) {
    return (
      <main className="pay-focus">
        <section className="pay-card" aria-label="Payment sent" style={{ width: "100%", maxWidth: 460 }}>
          <div className="pay-receipt">
            <div className="pay-ring">
              <span className="ok">
                <CheckIcon size={26} />
              </span>
            </div>
            <h1>Sent</h1>
            <div className="big">
              {trim(order.fiatAmount)} {order.fiatCurrency}
            </div>
            <p className="meta">
              {trim(order.settlementAmount)} {order.settlementCurrency} · {order.statusLabel ?? "processing"}
            </p>

            <div className="pay-rows">
              <div className="r">
                Order <b>{order.id.slice(0, 8)}…</b>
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
              <div className="r">
                Vendor status <b>{order.statusLabel ?? String(order.status)}</b>
              </div>
            </div>

            <div className="pay-receipt acts">
              <Link className="pay-btn ghost" href="/activity">
                View activity
              </Link>
              <Link className="pay-btn blue" href="/">
                Done
              </Link>
            </div>
          </div>
        </section>
      </main>
    );
  }

  return (
    <main className="pay-focus">
      <div className="pay-col" style={{ width: "100%", maxWidth: 460 }}>
        <button
          type="button"
          className="pay-ib"
          aria-label="Back"
          onClick={() => router.back()}
          style={{ width: 40, height: 40, alignSelf: "flex-start" }}
        >
          <ArrowLeft size={18} />
        </button>

        <div className="pay-page-title">
          <h1>Pay a merchant</h1>
          <p className="pay-sub" style={{ marginTop: 6 }}>
            The code is quoted in local currency; you pay USDC on Stellar and the merchant is paid by Gaian.
          </p>
        </div>

        <section className="pay-card" aria-label="Merchant payment">
          <div className="pay-eyebrow" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ScanIcon size={15} /> Code captured
          </div>
          <p className="pay-code">
            {qrString.slice(0, 72)}
            {qrString.length > 72 ? "…" : ""}
          </p>

          {!isAuthenticated ? (
            <>
              <p className="pay-sub" style={{ marginTop: 14 }}>
                Sign in with your wallet. The quote is tied to your verified identity, not to this browser.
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
            <p className="pay-sub" style={{ marginTop: 14 }}>
              Opening your payout identity…
            </p>
          ) : !user.kycApproved ? (
            <>
              <p className="pay-sub" style={{ marginTop: 14 }}>
                Gaian needs your identity before it will quote a merchant payment:{" "}
                {user.kycStatus.replaceAll("_", " ").toLowerCase()}.
              </p>
              <div className="pay-acts">
                <Link className="pay-btn blue" href="/bank" style={{ gridColumn: "1 / -1" }}>
                  Verify identity
                </Link>
              </div>
            </>
          ) : (
            <>
              <label className="pay-field" style={{ marginTop: 14 }}>
                <span className="scan-label">
                  Amount{quote?.fiatCurrency === undefined ? "" : ` in ${quote.fiatCurrency}`} (optional)
                </span>
                <input
                  className="pay-input"
                  inputMode="decimal"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ""))}
                  placeholder="Leave empty to use the code's own amount"
                  autoComplete="off"
                />
              </label>

              {quote === null ? (
                <div className="pay-acts" style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="pay-btn blue"
                    style={{ gridColumn: "1 / -1" }}
                    disabled={busy}
                    onClick={() => void startQuote()}
                  >
                    {busy ? "Quoting…" : "Get the rate"}
                  </button>
                </div>
              ) : (
                <>
                  <div className="pay-details" style={{ marginTop: 16 }}>
                    {merchantName === null ? null : (
                      <div className="d-row">
                        <span>Paying</span>
                        <b>
                          {merchantName}
                          {merchantAccount === null ? "" : ` · ${merchantAccount}`}
                        </b>
                      </div>
                    )}
                    {merchantBank === null ? null : (
                      <div className="d-row">
                        <span>Bank</span>
                        <b>{merchantBank}</b>
                      </div>
                    )}
                    <div className="d-row">
                      <span>Merchant receives</span>
                      <b>{fiatLine}</b>
                    </div>
                    <div className="d-row">
                      <span>You pay</span>
                      <b>
                        {trim(quote.settlementAmount)} {quote.settlementCurrency ?? net.usdc.code}
                      </b>
                    </div>
                    <div className="d-row">
                      <span>Rate</span>
                      <b>{quote.exchangeRate ?? "—"}</b>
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
                      onClick={() => void startQuote()}
                    >
                      Re-quote
                    </button>
                    <button
                      type="button"
                      className="pay-btn blue"
                      disabled={busy || expired}
                      onClick={() => void pay()}
                    >
                      {busy ? "Sending…" : "Sign and pay"}
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {error !== null ? (
            <p className="pay-hint bad" role="alert" style={{ marginTop: 12 }}>
              {error}
            </p>
          ) : null}
        </section>

        <p className="pay-flow-note">
          The merchant is paid in local currency by Gaian. Your wallet signs one USDC payment; no key leaves it.
        </p>
      </div>
    </main>
  );
}
