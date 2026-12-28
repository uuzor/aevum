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
  const {
    adapter,
    address,
    isAuthenticated,
    needsDeviceApproval,
    hasPasskey,
    passkeySupported,
    approveWithPasskey,
  } = useCavosAdapter();
  const { status, error, retryInSeconds, retry } = useCavosSession(adapter, address);
  const [approval, setApproval] = useState<string | null>(null);

  // Approving a device means unwrapping the wallet key with a passkey that was
  // added to the wallet earlier. Both halves have to be there: a passkey on the
  // wallet (`hasPasskey`, read from the account on chain) and a platform
  // authenticator on this device to answer its prompt.
  const canApprove = hasPasskey && passkeySupported;

  const approve = async () => {
    setApproval(null);
    try {
      await approveWithPasskey();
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
          <b>Signed in as {shortAddress(address)}, but this browser cannot sign for that wallet.</b>{" "}
          {canApprove ? (
            <>
              The key was created in another browser and this one has no copy of it. A passkey is on the
              wallet, so approving this device restores signing here.{" "}
              <button type="button" onClick={() => void approve()} style={inlineLink}>
                Approve this device with your passkey
              </button>
            </>
          ) : (
            <>
              The key was created in another browser and this one has no copy of it, so balances here are
              read-only and nothing can be sent. This wallet has no passkey for another device to unlock —
              open it in the browser that created it and add one there, then approve this device.
            </>
          )}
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
            {retryInSeconds === null || retryInSeconds === 0 ? (
              <button type="button" onClick={retry} style={inlineLink}>
                Try again
              </button>
            ) : (
              <button type="button" disabled style={inlineLink}>
                Try again in {retryInSeconds}s
              </button>
            )}
          </>
        )}
        {status === "idle" && "Preparing the session…"}
      </p>
    </div>
  );
}
