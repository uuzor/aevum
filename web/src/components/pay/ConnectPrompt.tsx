"use client";

import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { useCavosSession } from "@/aevum/wallet/useCavosSession";
import { shortAddress } from "@/lib/pay/format";
import { ConnectWalletButton } from "./ConnectWalletButton";
import { InfoIcon } from "./icons";

/**
 * The home note card: sign-in before a wallet exists, then the state of the API
 * session that the wallet's signature buys. Signing in here is what establishes
 * the bearer token every other call needs, so this card is the session's home.
 */
export function ConnectPrompt() {
  const { adapter, address, isAuthenticated } = useCavosAdapter();
  const { status, error, retry } = useCavosSession(adapter);

  if (!isAuthenticated || address === null) {
    return (
      <div className="pay-note-card">
        <InfoIcon size={18} />
        <p>
          <b>Sign in to Aevum Pay.</b> A Cavos wallet is created for you from your email — no
          extension, no seed phrase to write down — and your Stellar address signs for itself.
        </p>
        <div style={{ marginTop: 12 }}>
          <ConnectWalletButton label="Sign in with email" />
        </div>
      </div>
    );
  }

  return (
    <div className="pay-note-card">
      <InfoIcon size={18} />
      <p>
        <b>Signed in as {shortAddress(address)}.</b>{" "}
        {status === "signing-in" && "Waiting for your signature to open a session…"}
        {status === "ready" && "Session is live; requests are authenticated."}
        {status === "error" && (
          <>
            The session could not be opened: {error}.{" "}
            <button
              type="button"
              onClick={retry}
              style={{ background: "none", border: 0, padding: 0, cursor: "pointer", font: "inherit", textDecoration: "underline", textUnderlineOffset: 3, color: "var(--pay-ink)" }}
            >
              Try again
            </button>
            .
          </>
        )}
        {status === "idle" && "Preparing the session…"}
      </p>
    </div>
  );
}
