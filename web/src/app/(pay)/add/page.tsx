"use client";

import { addressUrl, links } from "@aevum-kit/aevum";
import Link from "next/link";
import { useAccount } from "wagmi";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { CopyButton } from "@/components/pay/CopyButton";
import { ArrowUpRight, InfoIcon, LockIcon, ReceiveIcon, WalletIcon } from "@/components/pay/icons";

const DISCORD_URL = "https://discord.gg/bYPhjmrSfK";

export default function AddMoneyPage() {
  const { address: connected, isConnected } = useAccount();
  const address = connected;
  return (
    <>
      <div className="pay-page-title">
        <h1>Add money</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Receive tUSD8, or get free test tokens from the Aevum faucet.
        </p>
      </div>

      <section className="pay-card" aria-label="Receive tUSD8">
        <div className="pay-savings" style={{ alignItems: "flex-start" }}>
          <div>
            <div className="pay-eyebrow">Receive</div>
            <div style={{ fontSize: 19, fontWeight: 600, letterSpacing: "-0.02em", marginTop: 4 }}>tUSD8 on Aevum</div>
          </div>
          <span className="pay-av icon" style={{ width: 38, height: 38 }}>
            <ReceiveIcon size={18} />
          </span>
        </div>

        <div
          style={{
            marginTop: 18,
            padding: "14px 16px",
            borderRadius: 16,
            background: "var(--pay-surface-2)",
            border: "1px solid var(--pay-line)",
          }}
        >
          <div className="pay-eyebrow" style={{ fontSize: 10 }}>
            {isConnected ? "Your connected wallet" : "No wallet connected"}
          </div>
          <div className="pay-addr" style={{ marginTop: 6, fontSize: 12.5, wordBreak: "break-all", color: "var(--pay-ink)" }}>
            {address ?? "—"}
          </div>
          {!isConnected && (
            <div className="pay-sub" style={{ marginTop: 6, fontSize: 12 }}>
              Connect a wallet to receive to your own address. There is no demo address to copy.
            </div>
          )}
        </div>

        {address ? (
          <div className="pay-acts" style={{ marginTop: 14, gridTemplateColumns: "1fr auto", alignItems: "center" }}>
            <CopyButton value={address} label="Copy address" className="pay-btn dark" />
            <a className="pay-ib" href={addressUrl(address)} target="_blank" rel="noreferrer" aria-label="Open the Aevum explorer">
              <ArrowUpRight size={18} />
            </a>
          </div>
        ) : (
          <div style={{ marginTop: 14 }}>
            <ConnectWalletButton wide />
          </div>
        )}

        <div className="pay-note-card" style={{ marginTop: 16 }}>
          <InfoIcon size={18} />
          <p>
            <b>Only send tUSD8 on Aevum Testnet (44005).</b> Tokens sent from another network or another asset can be
            lost. This is test money and has no real value.
          </p>
        </div>
      </section>

      <section className="pay-card" aria-label="Get test tUSD8">
        <div className="pay-savings" style={{ alignItems: "flex-start" }}>
          <div>
            <div className="pay-eyebrow">Faucet</div>
            <div style={{ fontSize: 19, fontWeight: 600, letterSpacing: "-0.02em", marginTop: 4 }}>Get test tUSD8</div>
            <div className="pay-sub" style={{ marginTop: 4 }}>
              1 tQDAY + 5 tUSD8, once per address.
            </div>
          </div>
          <span className="pay-av icon" style={{ width: 38, height: 38 }}>
            <WalletIcon size={18} />
          </span>
        </div>

        <ol className="pay-steps">
          <li>Join the QDay Discord and verify your account.</li>
          <li>
            {address ? (
              <>
                Run <span className="pay-kbd">/faucet {address.slice(0, 8)}…</span> with the address above.
              </>
            ) : (
              "Connect your wallet above, then run /faucet with your address."
            )}
          </li>
          <li>Come back here — your balance updates once the faucet payment lands.</li>
        </ol>

        <div className="pay-acts" style={{ marginTop: 16, gridTemplateColumns: "1fr 1fr" }}>
          <a className="pay-btn ghost" href={links.faucetWeb} target="_blank" rel="noreferrer">
            Web faucet
          </a>
          <a className="pay-btn ghost" href={DISCORD_URL} target="_blank" rel="noreferrer">
            Join Discord
          </a>
        </div>

        <p className="pay-sub" style={{ marginTop: 14, fontSize: 12.5 }}>
          The web faucet has its own rules and may skip addresses that already hold a mainnet balance. If it does, use
          the Discord command instead.
        </p>
      </section>

      <section className="pay-card" aria-label="From another wallet">
        <div className="pay-eyebrow">From another wallet</div>
        <p className="pay-sub" style={{ marginTop: 8 }}>
          Send tUSD8 to the address above from any wallet on Aevum Testnet. It arrives in the Main account, and the
          dashboard balance updates.
        </p>
        <div className="pay-acts" style={{ marginTop: 16, gridTemplateColumns: "1fr 1fr" }}>
          <Link href="/request" className="pay-btn dark">
            Request an invoice
          </Link>
          <Link href="/market" className="pay-btn ghost">
            Handle market
          </Link>
        </div>
      </section>

      <section className="pay-group" aria-label="Card or bank">
        <div className="g-row" aria-disabled="true" style={{ opacity: 0.55 }}>
          <span className="k">
            Card or bank transfer
            <small>Not available on testnet · no real money moves</small>
          </span>
          <span className="v">
            <LockIcon size={14} /> Soon
          </span>
        </div>
      </section>
    </>
  );
}
