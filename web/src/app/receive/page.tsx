"use client";

import { useMemo, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useRouter } from "next/navigation";
import { formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount } from "@/aevum/queries/useChain";
import { useAddTrustline } from "@/aevum/queries/usePayments";
import type { AssetRef } from "@/aevum/stellar/account";
import { describeHorizonError } from "@/aevum/stellar/execute";
import { WalletError } from "@/aevum/stellar/wallet";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ArrowLeft, ArrowUpRight } from "@/components/pay/icons";
import { CopyButton } from "@/components/pay/CopyButton";

interface ReceiveToken {
  key: string;
  /** `null` for XLM, which needs no trustline. */
  asset: AssetRef | null;
  code: string;
  issuer: string | null;
  balance: bigint;
  trusted: boolean;
}

export default function ReceivePage() {
  const router = useRouter();
  const { adapter, address, isAuthenticated, openModal } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const trustline = useAddTrustline({ wallet: adapter, address });
  const [tokenKey, setTokenKey] = useState<string | null>(null);

  // What this address can receive: XLM, the network's USDC even when the
  // trustline is missing (that is the case worth opening a line for), and any
  // other line the account already holds.
  const tokens = useMemo<ReceiveToken[]>(() => {
    const held = account.data?.balances ?? [];
    const list: ReceiveToken[] = [
      {
        key: "native",
        asset: null,
        code: "XLM",
        issuer: null,
        balance: held.find((entry) => entry.asset === null)?.balance ?? 0n,
        trusted: true,
      },
    ];

    const seen = new Set<string>();
    for (const entry of held) {
      if (entry.asset === null) continue;
      seen.add(`${entry.asset.code}:${entry.asset.issuer}`);
      list.push({
        key: `${entry.asset.code}:${entry.asset.issuer}`,
        asset: entry.asset,
        code: entry.asset.code,
        issuer: entry.asset.issuer,
        balance: entry.balance,
        trusted: entry.authorized,
      });
    }

    const usdcKey = `${net.usdc.code}:${net.usdc.issuer}`;
    if (!seen.has(usdcKey)) {
      list.push({
        key: usdcKey,
        asset: net.usdc,
        code: net.usdc.code,
        issuer: net.usdc.issuer,
        balance: 0n,
        trusted: false,
      });
    }

    const rank = (token: ReceiveToken) => (token.asset === null ? 0 : token.key === usdcKey ? 1 : 2);
    return list.sort((left, right) => rank(left) - rank(right) || left.code.localeCompare(right.code));
  }, [account.data, net.usdc]);

  const token = tokens.find((entry) => entry.key === tokenKey) ?? null;
  const explorer = `https://stellar.expert/explorer/${net.key === "mainnet" ? "public" : "testnet"}/account/${address ?? ""}`;
  const needsTrustline = token !== null && token.asset !== null && !token.trusted;

  const addTrustline = async () => {
    if (token === null || token.asset === null) return;
    try {
      await trustline.mutateAsync({ asset: token.asset });
    } catch (cause) {
      // The card's own error line reads this; a rejected signature is not a fault.
      if (!(cause instanceof WalletError && cause.code === "REJECTED")) {
        console.error(describeHorizonError(cause));
      }
    }
  };

  const back = () => {
    trustline.reset();
    if (tokenKey === null) router.push("/");
    else setTokenKey(null);
  };

  const trustlineError =
    trustline.isError &&
    (trustline.error instanceof WalletError && trustline.error.code === "REJECTED"
      ? "You cancelled the signature. No trustline was added."
      : describeHorizonError(trustline.error));

  return (
    <main className="pay-focus">
      <div className="pay-col" style={{ width: "100%", maxWidth: 460 }}>
        <button
          type="button"
          className="pay-ib"
          aria-label={tokenKey === null ? "Back to home" : "Back to tokens"}
          style={{ width: 40, height: 40, alignSelf: "flex-start" }}
          onClick={back}
        >
          <ArrowLeft size={18} />
        </button>

        {!isAuthenticated ? (
          <section className="pay-card" aria-label="Sign in to receive">
            <div className="pay-eyebrow">Receive</div>
            <p className="pay-sub" style={{ marginTop: 8 }}>
              Your address is your wallet's, so there is nothing to show until you sign in.
            </p>
            <div className="pay-acts">
              <button type="button" className="pay-btn blue" style={{ gridColumn: "1 / -1" }} onClick={() => openModal()}>
                Sign in
              </button>
            </div>
          </section>
        ) : account.isPending ? (
          <section className="pay-card" aria-label="Reading your account">
            <div className="pay-eyebrow">Receive</div>
            <p className="pay-sub" style={{ marginTop: 8 }} aria-live="polite">
              Reading your account from Stellar…
            </p>
          </section>
        ) : account.isError ? (
          <section className="pay-card" aria-label="Could not read your account">
            <div className="pay-eyebrow">Receive</div>
            <p className="pay-sub" style={{ marginTop: 8 }} role="alert">
              Couldn't read this account from Horizon. That is a network problem, not a wrong address.
            </p>
            <div className="pay-acts">
              <button
                type="button"
                className="pay-btn blue"
                style={{ gridColumn: "1 / -1" }}
                onClick={() => void account.refetch()}
              >
                Try again
              </button>
            </div>
          </section>
        ) : tokenKey === null ? (
          <section className="pay-card" aria-label="Choose a token to receive">
            <div className="pay-eyebrow">Receive</div>
            <h1 style={{ fontSize: 19, fontWeight: 600, letterSpacing: "-0.02em", marginTop: 4 }}>
              What are you receiving?
            </h1>
            <p className="pay-sub" style={{ marginTop: 6 }}>
              A token that isn't native needs a trustline on this account before it can arrive. Pick one and Aevum
              opens it for you.
            </p>

            <div className="pay-list" style={{ marginTop: 14 }}>
              {tokens.map((entry) => (
                <button
                  key={entry.key}
                  type="button"
                  className="pay-row"
                  onClick={() => {
                    trustline.reset();
                    setTokenKey(entry.key);
                  }}
                >
                  <div className="pay-row-main">
                    <div className="pay-row-title">{entry.code}</div>
                    <div className="pay-row-note">
                      {entry.asset === null
                        ? "Native · no trustline needed"
                        : entry.trusted
                          ? `Trusted · issued by ${entry.issuer?.slice(0, 6)}…${entry.issuer?.slice(-4)}`
                          : "No trustline yet · add it to receive this"}
                    </div>
                  </div>
                  <div className="pay-row-amt">
                    <span className="a">{formatAmount(entry.balance)}</span>
                  </div>
                </button>
              ))}
            </div>
          </section>
        ) : token === null ? (
          <section className="pay-card" aria-label="Choose a token first">
            <h1 style={{ fontSize: 19, fontWeight: 600 }}>Choose a token first</h1>
            <div className="pay-acts">
              <button type="button" className="pay-btn blue" style={{ gridColumn: "1 / -1" }} onClick={() => setTokenKey(null)}>
                Back to tokens
              </button>
            </div>
          </section>
        ) : needsTrustline ? (
          <section className="pay-card" aria-label={`Add a ${token.code} trustline`}>
            <div className="pay-eyebrow">Receive · {token.code}</div>
            <h1 style={{ fontSize: 19, fontWeight: 600, letterSpacing: "-0.02em", marginTop: 4 }}>
              Open a {token.code} trustline
            </h1>
            <p className="pay-sub" style={{ marginTop: 8 }}>
              This account has no {token.code} trustline, so a payment of {token.code} to it would fail on the network
              — the sender pays the fee and you receive nothing. A trustline is one signed change; it costs the
              network fee and locks 0.5 XLM of reserve, which comes back when the line is closed.
            </p>

            <div className="pay-acts" style={{ marginTop: 14 }}>
              <button
                type="button"
                className="pay-btn blue"
                style={{ gridColumn: "1 / -1" }}
                disabled={trustline.isPending}
                onClick={() => void addTrustline()}
              >
                {trustline.isPending ? "Waiting for your signature…" : `Add ${token.code} trustline`}
              </button>
            </div>

            {trustlineError && (
              <p className="pay-sub" style={{ marginTop: 10, color: "var(--pay-down)" }} role="alert">
                {trustlineError}
              </p>
            )}

            <p className="pay-flow-note" style={{ marginTop: 14 }}>
              The QR appears once the trustline is on the ledger, so nobody sends {token.code} into a wallet that
              cannot hold it.
            </p>
          </section>
        ) : (
          <section className="pay-card" aria-label={`Receive ${token.code}`}>
            <div className="pay-eyebrow">Receive · {token.code}</div>
            <h1 style={{ fontSize: 19, fontWeight: 600, letterSpacing: "-0.02em", marginTop: 4 }}>
              {token.code} on Stellar {net.label}
            </h1>

            <div className="pay-qr">
              <QRCodeSVG
                value={address ?? ""}
                size={196}
                marginSize={0}
                level="M"
                bgColor="#ffffff"
                fgColor="#0b0b0c"
                title={`Stellar address ${address ?? ""}`}
              />
            </div>

            <p className="pay-sub" style={{ marginTop: 12, textAlign: "center" }}>
              Scan with any Stellar wallet, or copy the address.
            </p>

            <div className="pay-addr-box">
              <span className="pay-addr" style={{ fontSize: 12.5, wordBreak: "break-all" }}>
                {address}
              </span>
            </div>

            <div className="pay-acts" style={{ marginTop: 14, gridTemplateColumns: "1fr auto", alignItems: "center" }}>
              <CopyButton value={address ?? ""} label="Copy address" className="pay-btn blue" />
              <a className="pay-ib" href={explorer} target="_blank" rel="noreferrer" aria-label="Open this account on stellar.expert">
                <ArrowUpRight size={18} />
              </a>
            </div>

            {account.data?.exists === false && (
              <div className="pay-note-card" style={{ marginTop: 16 }}>
                <p>
                  <b>This account is not on the ledger yet.</b> A Stellar account has to hold the base reserve in
                  XLM before anything can reach it. Send at least 1 XLM here first, then {token.code}.
                </p>
              </div>
            )}

            {token.asset !== null && (
              <p className="pay-sub" style={{ marginTop: 12 }}>
                {token.code} must come from issuer <span style={{ wordBreak: "break-all" }}>{token.issuer}</span>.
                A token with the same code from anywhere else will not arrive.
              </p>
            )}
          </section>
        )}

        <p className="pay-flow-note">
          Only send {token?.code ?? net.usdc.code} on Stellar {net.label} to this address. An address is the same on
          testnet and mainnet, so a payment from the other network will not arrive here.
        </p>
      </div>
    </main>
  );
}
