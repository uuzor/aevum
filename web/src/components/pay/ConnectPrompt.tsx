"use client";

import Link from "next/link";
import { useNetwork } from "@/lib/network";
import { usePay } from "@/lib/pay/store";
import { ConnectWalletButton } from "./ConnectWalletButton";
import { InfoIcon } from "./icons";

/**
 * The home note card, state-aware: a real connect/switch action when the
 * wallet can't supply live data yet, and nothing once it can.
 */
export function ConnectPrompt() {
  const { live, connected } = usePay();
  const { net, select } = useNetwork();

  if (live) return null;

  return (
    <div className="pay-note-card">
      <InfoIcon size={18} />
      {connected ? (
        <p>
          <b>Wrong network.</b> Your wallet is connected, but not on <b>{net.label}</b>, so balances and
          recent payments are hidden rather than invented.{" "}
          <button
            type="button"
            onClick={() => select(net.key)}
            style={{ background: "none", border: 0, padding: 0, cursor: "pointer", font: "inherit", textDecoration: "underline", textUnderlineOffset: 3, color: "var(--pay-ink)" }}
          >
            Switch to {net.label}
          </button>
          .
        </p>
      ) : (
        <p>
          <b>Connect your wallet</b> and the Main balance and Recent list read your real tUSD8 on{" "}
          <b>{net.label}</b>. Until then they stay empty — no demo amounts. After connecting,{" "}
          <Link
            href="/add"
            style={{ textDecoration: "underline", textUnderlineOffset: 3, color: "var(--pay-ink)" }}
          >
            get test tUSD8
          </Link>
          .
        </p>
      )}
      {!connected && (
        <div style={{ marginTop: 12 }}>
          <ConnectWalletButton label="Connect wallet" />
        </div>
      )}
    </div>
  );
}
