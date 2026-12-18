"use client";

import Link from "next/link";
import { useState } from "react";
import { api, ApiError } from "@/aevum/api";
import type { RampUserView } from "@/aevum/api/types";
import { useSession } from "@/aevum/queries/useSession";
import { signIn } from "@/aevum/stellar/auth";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ArrowLeft } from "@/components/pay/icons";

/**
 * The bank payout runs on the API's ramp service, so it needs two things the
 * card does not: a session token and a Gaian user. Both are obtained here, in
 * that order, and the KYC state is read back from Gaian rather than assumed —
 * there is no webhook, so approval is only ever what the API reports.
 */
export default function BankPage() {
  const { adapter, isAuthenticated, openModal } = useCavosAdapter();
  const session = useSession();
  const [user, setUser] = useState<RampUserView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const explain = (cause: unknown) =>
    cause instanceof ApiError || cause instanceof Error ? cause.message : "Something went wrong";

  const start = async () => {
    if (adapter === null) {
      openModal();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (session === null) await signIn(adapter);
      const { user } = await api.ramp.ensureUser();
      setUser(user);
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
      const { url } = await api.ramp.kycLink(user.id);
      window.location.assign(url);
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  };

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

        <section className="pay-card" aria-label="Bank payout setup">
          {!isAuthenticated ? (
            <>
              <div className="pay-eyebrow">Step 1 of 2</div>
              <p className="pay-sub" style={{ marginTop: 8 }}>
                A payout is tied to your account, so sign in with your wallet first.
              </p>
              <div className="pay-acts">
                <button type="button" className="pay-btn blue" style={{ gridColumn: "1 / -1" }} onClick={() => openModal()}>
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
          ) : user.kycApproved ? (
            <>
              <div className="pay-eyebrow">Verified</div>
              <p className="pay-sub" style={{ marginTop: 8 }}>
                Identity verified. The payout form — amount, bank account and the locked rate — is the next thing to
                build on this page.
              </p>
            </>
          ) : (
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
          )}

          {error !== null && (
            <p className="pay-sub" style={{ marginTop: 12, color: "var(--pay-down)" }} role="alert">
              {error}
            </p>
          )}
        </section>

        <p className="pay-flow-note">
          Payouts are live in Vietnam, the Philippines, Thailand, Indonesia, Brazil, Argentina, Peru and Colombia.
          The rate is locked for 120 seconds once quoted.
        </p>
      </div>
    </main>
  );
}
