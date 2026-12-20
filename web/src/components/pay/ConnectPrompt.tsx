"use client";

import { useState, type CSSProperties } from "react";

import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { useCavosSession } from "@/aevum/wallet/useCavosSession";
import { shortAddress } from "@/aevum/format";
import { ConnectWalletButton } from "./ConnectWalletButton";
import { AlertIcon, InfoIcon } from "./icons";

/** A link that reads as part of the sentence around it. */
const inlineLink: CSSProperties = {
  background: "none",
  border: 0,
  padding: 0,
  cursor: "pointer",
  font: "inherit",
  textDecoration: "underline",
  textUnderlineOffset: 3,
  color: "var(--pay-ink)",
};

/**
 * The home note card: sign-in before a wallet exists, then the state of the API
 * session that the wallet's signature buys. Signing in here is what establishes
 * the bearer token every other call needs, so this card is the session's home.
 */
export function ConnectPrompt() {
  const { adapter, address, isAuthenticated, needsDeviceApproval, authorizeDevice } = useCavosAdapter();
  const { status, error, retry } = useCavosSession(adapter);
  const [approval, setApproval] = useState<string | null>(null);

  const approve = async () => {
    setApproval(null);
    try {
      await authorizeDevice();
    } catch (cause) {
      setApproval(cause instanceof Error ? cause.message : "this device could not be approved");
    }
  };

  // Signed in, but the key that signs is somewhere else. There is no session to
  // open from here, so say what is true instead of offering a retry that cannot
  // succeed.
  if (needsDeviceApproval && address !== null) {
    return (
      <div className="pay-note-card">
        <AlertIcon size={18} />
        <p>
          <b>Signed in as {shortAddress(address)}, but this browser cannot sign for that wallet.</b> The
          key was created on another browser, device or site address and this one never received a copy,
          so balances here are read-only and nothing can be sent. If the wallet has a passkey, approving
          this device brings signing back; without one it only works on the device that created it.{" "}
          <button type="button" onClick={() => void approve()} style={inlineLink}>
            Verify this device
          </button>
          {approval === null ? null : (
            <>
              {" "}
              <span className="pay-hint bad" role="alert">
                {approval}
              </span>
            </>
          )}
        </p>
      </div>
    );
  }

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
            <button type="button" onClick={retry} style={inlineLink}>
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
