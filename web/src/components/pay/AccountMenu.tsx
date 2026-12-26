"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { shortAddress } from "@/aevum/format";
import { formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount } from "@/aevum/queries/useChain";
import { nativeReserve } from "@/aevum/stellar/account";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { CopyButton } from "./CopyButton";
import { AlertIcon, ChevronDown, SignOutIcon } from "./icons";

/**
 * The header's account control: sign-in while signed out, and once signed in a
 * menu with who you are, your XLM that is actually spendable, the address, and
 * sign out. XLM is shown net of the reserve because the reserve cannot leave the
 * account — the same number the send screen will let you move.
 */
export function AccountMenu() {
  const {
    address,
    user,
    isAuthenticated,
    logout,
    needsDeviceApproval,
    hasPasskey,
    passkeySupported,
    approveWithPasskey,
    addPasskey,
  } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const [open, setOpen] = useState(false);
  const [approval, setApproval] = useState<string | null>(null);
  const [passkey, setPasskey] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const pathname = usePathname();

  // The shell survives navigation, so the menu has to close itself or it hangs
  // open over the next page.
  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (root.current !== null && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // Signed out, the menu is nothing: each screen already carries one sign-in
  // button, in the copy that explains the Cavos email wallet. A second one in
  // the chrome is a second decision for the same action.
  if (!isAuthenticated || address === null) return null;

  // The kit says why it cannot approve, and that reason is the only useful thing
  // to show here — a retry without it is a dead end. Approving means unwrapping
  // the key with a passkey the wallet already carries, which is why both halves
  // are checked before the action is offered at all.
  const canApprove = hasPasskey && passkeySupported;

  const approve = async () => {
    setApproval(null);
    try {
      await approveWithPasskey();
    } catch (cause) {
      setApproval(cause instanceof Error ? cause.message : "this device could not be approved");
    }
  };

  const keepPasskey = async () => {
    setPasskey(null);
    try {
      await addPasskey();
      setPasskey("Passkey added. This wallet can now be opened on another device.");
    } catch (cause) {
      setPasskey(cause instanceof Error ? cause.message : "the passkey could not be added");
    }
  };

  const spendableXlm =
    account.data === undefined
      ? null
      : account.data.exists === false
        ? 0n
        : (() => {
            const free = account.data.xlm - nativeReserve(account.data.subentryCount);
            return free > 0n ? free : 0n;
          })();

  const name = user?.name ?? user?.email ?? "Cavos wallet";
  const detail = user?.name !== undefined && user?.email !== undefined ? user.email : (user?.provider ?? net.label);

  return (
    <div className="pay-account" ref={root} data-open={open}>
      <button
        type="button"
        className="pay-connect-btn is-address sm"
        title={address}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {shortAddress(address)}
        <span className="chev">
          <ChevronDown size={14} />
        </span>
      </button>

      {open && (
        <div className="pay-menu" role="menu" aria-label="Account">
          <div className="pay-menu-id">
            <span className="pay-menu-avatar" aria-hidden="true">
              {name.slice(0, 1)}
            </span>
            <div>
              <div className="pay-menu-name">{name}</div>
              {detail !== "" && <div className="pay-menu-sub">{detail}</div>}
            </div>
          </div>

          <div className="pay-menu-bal">
            <span className="k">XLM available</span>
            <span className="v">
              {spendableXlm === null
                ? "reading…"
                : `${formatAmount(spendableXlm)} XLM`}
            </span>
          </div>

          <div className="pay-menu-addr">
            <span className="pay-addr">{address}</span>
            <CopyButton value={address} label="Copy address" />
          </div>

          {needsDeviceApproval && (
            <div className="pay-menu-warn" role="alert">
              <AlertIcon size={14} />
              <div>
                <b>This browser can't sign for this wallet.</b>
                {canApprove ? (
                  <button type="button" className="pay-menu-fix" onClick={() => void approve()}>
                    Approve this device with your passkey
                  </button>
                ) : (
                  <span className="pay-menu-why">
                    This wallet has no passkey, so it only signs in the browser that created it. Open it
                    there and add a passkey.
                  </span>
                )}
                {approval !== null && <span className="pay-menu-why">{approval}</span>}
              </div>
            </div>
          )}

          {/* Signs here, but on no other device: nothing is wrong until the
              browser is gone, so the fix is offered as upkeep rather than a
              warning. */}
          {!needsDeviceApproval && !hasPasskey && passkeySupported && (
            <div className="pay-menu-note">
              <b>This wallet only opens in this browser.</b>
              Add a passkey and it can be approved on another device.
              <button type="button" className="pay-menu-fix" onClick={() => void keepPasskey()}>
                Add a passkey
              </button>
              {passkey !== null && <span className="pay-menu-why">{passkey}</span>}
            </div>
          )}

          <button
            type="button"
            role="menuitem"
            className="pay-menu-signout"
            onClick={() => {
              setOpen(false);
              logout();
            }}
          >
            <SignOutIcon size={16} />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
