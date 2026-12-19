"use client";

/**
 * Settings on Stellar: who you are, and where your money can be sent.
 *
 * Saved banks live on the API, not in this browser, so they survive a device
 * change and are never re-typed into a signature. The number is shown masked;
 * the full one is used only when a quote is built server-side.
 */
import Link from "next/link";
import { useState } from "react";

import { ApiError } from "@/aevum/api";
import type { SavedPayoutAccount } from "@/aevum/api/types";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import {
  useDeletePayoutAccount,
  usePayoutAccounts,
  useSavePayoutAccount,
  useSetDefaultPayoutAccount,
} from "@/aevum/queries/useRamp";
import { useSession } from "@/aevum/queries/useSession";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { CopyButton } from "@/components/pay/CopyButton";
import { CheckIcon, LockIcon, PlusIcon, TrashIcon } from "@/components/pay/icons";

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

export default function SettingsPage() {
  const net = networkConfig(useStellarNetwork());
  const { address, isAuthenticated, openModal, logout } = useCavosAdapter();
  const session = useSession();

  const accounts = usePayoutAccounts();
  const saveAccount = useSavePayoutAccount();
  const removeAccount = useDeletePayoutAccount();
  const setDefault = useSetDefaultPayoutAccount();

  const [adding, setAdding] = useState(false);
  const [country, setCountry] = useState("PH");
  const [bankCode, setBankCode] = useState("");
  const [accountNumber, setAccountNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const explain = (cause: unknown) =>
    cause instanceof ApiError || cause instanceof Error ? cause.message : "Something went wrong";

  const saved = accounts.data ?? [];

  const add = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      if (bankCode.trim() === "") throw new Error("Enter the bank's BIN, e.g. 010530000 for BDO.");
      if (accountNumber.trim().length < 4) throw new Error("Enter the account number.");
      const { account, created } = await saveAccount.mutateAsync({
        country,
        bankCode: bankCode.trim(),
        accountNumber: accountNumber.trim(),
        isDefault: saved.length === 0,
      });
      setNotice(
        created
          ? `${account.beneficiaryName ?? "Account"} saved${account.isDefault ? " as your default" : ""}.`
          : "That account was already saved; its details are up to date.",
      );
      setAdding(false);
      setBankCode("");
      setAccountNumber("");
    } catch (cause) {
      setError(explain(cause));
    } finally {
      setBusy(false);
    }
  };

  const makeDefault = async (account: SavedPayoutAccount) => {
    setError(null);
    setNotice(null);
    try {
      await setDefault.mutateAsync(account.id);
      setNotice(`${account.beneficiaryName ?? "Account"} is now the default payout account.`);
    } catch (cause) {
      setError(explain(cause));
    }
  };

  const forget = async (account: SavedPayoutAccount) => {
    setError(null);
    setNotice(null);
    try {
      await removeAccount.mutateAsync(account.id);
      setNotice("Account removed.");
    } catch (cause) {
      setError(explain(cause));
    }
  };

  return (
    <main className="pay-focus">
      <div className="pay-col" style={{ width: "100%", maxWidth: 520 }}>
        <div className="pay-page-title">
          <h1>Settings</h1>
          <p className="pay-sub" style={{ marginTop: 6 }}>
            Your wallet, and the bank accounts a payout can go to.
          </p>
        </div>

        <section className="pay-card" aria-label="Account">
          <div className="pay-eyebrow">Account</div>
          {!isAuthenticated ? (
            <>
              <p className="pay-sub" style={{ marginTop: 8 }}>
                Sign in with your wallet to manage payout accounts.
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
          ) : (
            <>
              <div className="pay-rows" style={{ marginTop: 10 }}>
                <div className="r">
                  <span>Address</span>
                  <b>
                    {address === null ? "—" : `${address.slice(0, 6)}…${address.slice(-6)}`}
                    {address === null ? null : <CopyButton value={address} label="Copy address" />}
                  </b>
                </div>
                <div className="r">
                  <span>Network</span>
                  <b>
                    {net.label} · {net.usdc.code}
                  </b>
                </div>
                <div className="r">
                  <span>Session</span>
                  <b>{session === null ? "not signed in to the API" : "signed in"}</b>
                </div>
              </div>
              <div className="pay-acts" style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="pay-btn ghost"
                  style={{ gridColumn: "1 / -1" }}
                  onClick={() => logout()}
                >
                  Sign out
                </button>
              </div>
            </>
          )}
        </section>

        <section className="pay-card" aria-label="Saved bank accounts" style={{ marginTop: 14 }}>
          <div className="pay-head">
            <h2 style={{ fontSize: 17, fontWeight: 600 }}>Bank accounts</h2>
            <button
              type="button"
              className="pay-btn ghost"
              style={{ width: "auto", padding: "0 14px", height: 38, marginLeft: "auto" }}
              disabled={!isAuthenticated}
              onClick={() => {
                setAdding((value) => !value);
                setError(null);
                setNotice(null);
              }}
            >
              <PlusIcon size={15} /> Add
            </button>
          </div>
          <p className="pay-sub" style={{ marginTop: 6 }}>
            Saved on the API and reused for one-tap payouts. The number is shown masked; only a quote uses the
            full one.
          </p>

          {!isAuthenticated ? null : accounts.isLoading ? (
            <p className="pay-hint" style={{ marginTop: 10 }}>
              Loading…
            </p>
          ) : saved.length === 0 && !adding ? (
            <p className="pay-hint" style={{ marginTop: 10 }}>
              No accounts yet. Add one here, or save one while sending to a bank.
            </p>
          ) : (
            <div className="pay-rows" style={{ marginTop: 12 }}>
              {saved.map((account) => (
                <div className="r" key={account.id}>
                  <span>
                    {account.beneficiaryName ?? "Beneficiary"}
                    <br />
                    <span className="scan-payload">
                      {account.country} · {account.bankCode} · {account.accountNumberMasked}
                    </span>
                  </span>
                  <b style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    {account.isDefault ? (
                      <span className="pay-eyebrow" style={{ display: "inline-flex", gap: 4 }}>
                        <CheckIcon size={12} /> default
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="pay-btn ghost"
                        style={{ width: "auto", height: 32, padding: "0 10px", fontSize: 12.5 }}
                        onClick={() => void makeDefault(account)}
                      >
                        Make default
                      </button>
                    )}
                    <button
                      type="button"
                      className="pay-ib sm"
                      aria-label="Remove this account"
                      onClick={() => void forget(account)}
                    >
                      <TrashIcon size={15} />
                    </button>
                  </b>
                </div>
              ))}
            </div>
          )}

          {adding ? (
            <div style={{ marginTop: 14, display: "grid", gap: 12 }}>
              <label className="pay-field">
                <span className="scan-label">Country</span>
                <select className="pay-input" value={country} onChange={(event) => setCountry(event.target.value)}>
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
                <span className="scan-label">
                  <LockIcon size={12} /> Stored on the API. The bank&apos;s own name for the account is kept
                  alongside it.
                </span>
              </label>
              <div className="pay-acts">
                <button type="button" className="pay-btn ghost" onClick={() => setAdding(false)}>
                  Cancel
                </button>
                <button type="button" className="pay-btn blue" disabled={busy} onClick={() => void add()}>
                  {busy ? "Saving…" : "Save account"}
                </button>
              </div>
            </div>
          ) : null}

          {notice !== null ? (
            <p className="pay-hint" role="status" style={{ marginTop: 12 }}>
              {notice}
            </p>
          ) : null}
          {error !== null ? (
            <p className="pay-hint bad" role="alert" style={{ marginTop: 12 }}>
              {error}
            </p>
          ) : null}
        </section>

        <p className="pay-flow-note">
          Looking to pay someone out now? <Link href="/bank">Send to bank</Link> uses the default account.
        </p>
      </div>
    </main>
  );
}
