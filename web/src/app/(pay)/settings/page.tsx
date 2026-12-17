"use client";

import Link from "next/link";
import { useAccount, useDisconnect } from "wagmi";
import { Avatar } from "@/components/pay/Avatar";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { CopyButton } from "@/components/pay/CopyButton";
import { ChevronRight, InfoIcon } from "@/components/pay/icons";
import { usePay } from "@/lib/pay/store";
import { useNetwork } from "@/lib/network";
import { shortAddress } from "@/lib/pay/format";

export default function SettingsPage() {
  const { theme, setTheme, live } = usePay();
  const { net } = useNetwork();
  const { address, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const profileAddress = address;

  return (
    <>
      <div className="pay-page-title">
        <h1>Settings</h1>
      </div>

      <section className="pay-card" aria-label="Profile">
        <div className="pay-savings">
          <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0 }}>
            <Avatar name={isConnected ? "Connected wallet" : "No wallet"} hue={218} size={52} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 17, fontWeight: 600, letterSpacing: "-0.02em" }}>
                {isConnected ? "Connected wallet" : "No wallet connected"}
              </div>
              <div className="pay-addr" style={{ marginTop: 2 }}>
                {profileAddress ? shortAddress(profileAddress) : "—"}
              </div>
            </div>
          </div>
          {profileAddress && <CopyButton value={profileAddress} />}
        </div>
        <div className="pay-chip" style={{ marginTop: 16 }}>
          {live
            ? `${net.label} · tUSD8 · live balance`
            : isConnected
              ? `${net.label} · switch your wallet to load live data`
              : "Not connected · balances load from your wallet, never demo data"}
        </div>
        <div className="pay-acts" style={{ gridTemplateColumns: "1fr" }}>
          {isConnected ? (
            <button type="button" className="pay-btn dark" onClick={() => disconnect()}>
              Disconnect wallet
            </button>
          ) : (
            <ConnectWalletButton wide label="Connect wallet" />
          )}
        </div>
      </section>

      <section className="pay-group" aria-label="Appearance">
        <div className="g-row">
          <span className="k">Appearance</span>
          <div className="pay-theme" role="group" aria-label="Theme">
            <button type="button" aria-pressed={theme === "dark"} onClick={() => setTheme("dark")}>
              Dark
            </button>
            <button type="button" aria-pressed={theme === "light"} onClick={() => setTheme("light")}>
              Light
            </button>
          </div>
        </div>
      </section>

      <section className="pay-group" aria-label="Network">
        <Link href="/setup" className="g-row">
          <span className="k">
            Network
            <small>
              {net.label} · chain {net.chain.id}
            </small>
          </span>
          <span className="v">
            <ChevronRight size={16} />
          </span>
        </Link>
        <div className="g-row">
          <span className="k">
            Asset
            <small>tUSD8 · 6 decimals · EIP-3009</small>
          </span>
          <span className="v">Test money</span>
        </div>
      </section>

      <section className="pay-group" aria-label="Security">
        <Link href="/agents" className="g-row">
          <span className="k">
            Sessions and agents
            <small>Scoped session keys, spending caps, pause and revoke</small>
          </span>
          <span className="v">
            <ChevronRight size={16} />
          </span>
        </Link>
      </section>

      <section className="pay-group" aria-label="Developer tools">
        <Link href="/setup" className="g-row">
          <span className="k">Setup checker</span>
          <span className="v">
            <ChevronRight size={16} />
          </span>
        </Link>
        <Link href="/checkout" className="g-row">
          <span className="k">Checkout demo</span>
          <span className="v">
            <ChevronRight size={16} />
          </span>
        </Link>
        <Link href="/setup/activity" className="g-row">
          <span className="k">On-chain event log</span>
          <span className="v">
            <ChevronRight size={16} />
          </span>
        </Link>
        <Link href="/docs" className="g-row">
          <span className="k">Developer docs</span>
          <span className="v">
            <ChevronRight size={16} />
          </span>
        </Link>
      </section>

      <div className="pay-note-card">
        <InfoIcon size={18} />
        <p>
          <b>No custody, no accounts.</b> Aevum Pay never holds your funds and never stores a password. Balances and
          recent payments are read live from your connected wallet; without one, the app shows empty states, not
          demo data. Contacts you save stay in this browser only.
        </p>
      </div>
    </>
  );
}
