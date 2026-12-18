"use client";

import Link from "next/link";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { shortAddress } from "@/lib/pay/format";

/**
 * The one sign-in affordance for the Pay app: carried by the accent colour so
 * it never reads as a status label. Once signed in it renders a quiet link to
 * wallet settings instead, so callers can drop it in unconditionally.
 *
 * The wallet is Cavos, embedded: there is no extension to detect and nothing to
 * connect before the user picks a login method, so the button opens the modal.
 */
export function ConnectWalletButton({
  label = "Sign in",
  wide = false,
  small = false,
  onPress,
}: {
  label?: string;
  wide?: boolean;
  small?: boolean;
  /** Runs just before the modal opens (e.g. close the sheet you're in). */
  onPress?: () => void;
}) {
  const { address, isAuthenticated, openModal } = useCavosAdapter();

  if (isAuthenticated && address !== null) {
    return (
      <Link
        href="/settings"
        className={`pay-connect-btn is-address${small ? " sm" : ""}${wide ? " wide" : ""}`}
        title={address}
        aria-label="Wallet settings"
      >
        {shortAddress(address)}
      </Link>
    );
  }

  return (
    <button
      type="button"
      className={`pay-connect-btn${small ? " sm" : ""}${wide ? " wide" : ""}`}
      onClick={() => {
        onPress?.();
        openModal();
      }}
    >
      {label}
    </button>
  );
}
