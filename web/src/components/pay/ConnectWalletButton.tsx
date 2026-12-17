"use client";

import { useConnectModal } from "@rainbow-me/rainbowkit";
import Link from "next/link";
import { useAccount } from "wagmi";
import { shortAddress } from "@/lib/pay/format";

/**
 * The one connect affordance for the Pay app: carried by the accent colour so
 * it never reads as a status label (the old grey `.pay-net` pill did). When a
 * wallet is already connected it renders a quiet link to wallet settings
 * instead, so callers can drop it in unconditionally.
 */
export function ConnectWalletButton({
  label = "Connect wallet",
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
  const { address, isConnected } = useAccount();
  const { openConnectModal } = useConnectModal();

  if (isConnected && address) {
    return (
      <Link href="/settings" className={`pay-connect-btn is-address${small ? " sm" : ""}${wide ? " wide" : ""}`} title={address} aria-label="Wallet settings">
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
        openConnectModal?.();
      }}
    >
      {label}
    </button>
  );
}
