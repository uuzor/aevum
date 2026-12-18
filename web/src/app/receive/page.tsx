"use client";

import { QRCodeSVG } from "qrcode.react";
import { useRouter } from "next/navigation";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount } from "@/aevum/queries/useChain";
import { useAddTrustline } from "@/aevum/queries/usePayments";
import { hasTrustline } from "@/aevum/stellar/account";
import { describeHorizonError } from "@/aevum/stellar/execute";
import { WalletError } from "@/aevum/stellar/wallet";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ArrowLeft, ArrowUpRight } from "@/components/pay/icons";
import { CopyButton } from "@/components/pay/CopyButton";

export default function ReceivePage() {
  const router = useRouter();
  const { adapter, address, isAuthenticated, openModal } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const trustline = useAddTrustline({ wallet: adapter, address });

  const state = !isAuthenticated
    ? "signed-out"
    : account.isPending
      ? "loading"
      : account.isError
        ? "error"
        : account.data?.exists === false
          ? "unfunded"
          : hasTrustline(account.data!, net.usdc)
            ? "ready"
            : "no-trustline";

  const explorer = `https://stellar.expert/explorer/${net.key === "mainnet" ? "public" : "testnet"}/account/${address ?? ""}`;

  const addTrustline = async () => {
    try {
      await trustline.mutateAsync({ asset: net.usdc });
    } catch (cause) {
      // The button's own error line reads this; a rejected signature is not a fault.
      if (!(cause instanceof WalletError && cause.code === "REJECTED")) {
        console.error(describeHorizonError(cause));
      }
    }
  };

  return (
    <main className="pay-focus">
      <div className="pay-col" style={{ width: "100%", maxWidth: 460 }}>
        <button
          type="button"
          className="pay-ib"
          aria-label="Back to home"
          style={{ width: 40, height: 40, alignSelf: "flex-start" }}
          onClick={() => router.push("/")}
        >
          <ArrowLeft size={18} />
        </button>

        {state === "signed-out" ? (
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
        ) : (
          <section className="pay-card" aria-label={`Receive ${net.usdc.code}`}>
            <div className="pay-eyebrow">Receive</div>
            <h1 style={{ fontSize: 19, fontWeight: 600, letterSpacing: "-0.02em", marginTop: 4 }}>
              {net.usdc.code} on Stellar {net.label}
            </h1>

            {state === "loading" ? (
              <p className="pay-sub" style={{ marginTop: 10 }} aria-live="polite">
                Reading your account from Stellar…
              </p>
            ) : state === "error" ? (
              <>
                <p className="pay-sub" style={{ marginTop: 10 }} role="alert">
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
              </>
            ) : (
              <>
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

                {state === "unfunded" && (
                  <div className="pay-note-card" style={{ marginTop: 16 }}>
                    <p>
                      <b>This account is not on the ledger yet.</b> A Stellar account has to hold the base reserve in
                      XLM before anything can reach it. Send at least 1 XLM here first, then {net.usdc.code}.
                    </p>
                  </div>
                )}

                {state === "no-trustline" && (
                  <>
                    <div className="pay-note-card" style={{ marginTop: 16 }}>
                      <p>
                        <b>No {net.usdc.code} trustline yet.</b> Until this account trusts {net.usdc.code}, a payment of
                        it will fail on the network — the sender pays the fee and you receive nothing.
                      </p>
                    </div>
                    <div className="pay-acts">
                      <button
                        type="button"
                        className="pay-btn dark"
                        style={{ gridColumn: "1 / -1" }}
                        disabled={trustline.isPending}
                        onClick={() => void addTrustline()}
                      >
                        {trustline.isPending ? "Waiting for your signature…" : `Add ${net.usdc.code} trustline`}
                      </button>
                    </div>
                    {trustline.isError && (
                      <p className="pay-sub" style={{ marginTop: 10, color: "var(--pay-down)" }} role="alert">
                        {trustline.error instanceof WalletError && trustline.error.code === "REJECTED"
                          ? "You cancelled the signature. No trustline was added."
                          : describeHorizonError(trustline.error)}
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </section>
        )}

        <p className="pay-flow-note">
          Only send {net.usdc.code} on Stellar {net.label} to this address. An address is the same on testnet and
          mainnet, so a payment from the other network will not arrive here.
        </p>
      </div>
    </main>
  );
}
