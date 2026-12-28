"use client";

/**
 * Cavos, as a `WalletAdapter`.
 *
 * The React provider owns the login modal, the OAuth redirect and the callback,
 * so the adapter does not connect anything itself — it wraps whichever wallet
 * the provider currently holds. `connect()` therefore only succeeds once the
 * user is signed in, and the UI drives sign-in through `login`/`openModal`.
 *
 * The account address and the key that signs are different things here: Cavos
 * signs messages with a control key that is a signer on the account, which is
 * why `signMessage` returns the key alongside the signature.
 */
import { useMemo } from "react";
import { useCavos } from "@cavos/kit/react";
import {
  toBase64,
  WalletError,
  type SignedMessage,
  type WalletAdapter,
  type WalletConnection,
} from "../stellar/wallet";

/**
 * OAuth providers go through `login`. Email is a code flow inside the modal, so
 * it is `openModal()` rather than a provider name — the kit does not accept
 * "email" here.
 */
export type CavosOAuthProvider = "google" | "apple" | "github" | "telegram";

/** What Cavos knows about the signed-in person: no profile of our own. */
export interface CavosUser {
  userId: string;
  email?: string;
  /** Display name from the OAuth id_token; unset for email sign-in. */
  name?: string;
  provider?: string;
}

export interface CavosAdapterState {
  /**
   * `null` when there is no wallet, and also when the signed-in wallet belongs
   * to another device: a key this browser does not hold cannot sign, so nothing
   * downstream may treat it as connected and fire a signature that must fail.
   */
  adapter: WalletAdapter | null;
  address: string | null;
  user: CavosUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  /** Signed in, but this browser holds no key for the wallet (`needs-device-approval`). */
  needsDeviceApproval: boolean;
  /** The wallet carries a passkey, which is the only way this device can be approved. */
  hasPasskey: boolean;
  /** Whether this browser can use a platform passkey at all (Face ID, Touch ID, PIN, key). */
  passkeySupported: boolean;
  /**
   * Signs the wallet key over to a passkey, so another device can restore it.
   * Needs a device that already holds the key — i.e. the one that created it.
   */
  addPasskey: () => Promise<void>;
  /**
   * Restores the wallet on this device by unwrapping the key with a passkey
   * already added to the wallet. The only way in from a new browser.
   */
  approveWithPasskey: () => Promise<void>;
  /** Runs the kit's approval flow: a passkey prompt, or a refusal that says why. */
  authorizeDevice: () => Promise<void>;
  login: (provider?: CavosOAuthProvider) => void;
  openModal: () => void;
  logout: () => void;
}

export function useCavosAdapter(): CavosAdapterState {
  const {
    wallet,
    user,
    isAuthenticated,
    isLoading,
    login,
    openModal,
    logout,
    walletStatus,
    authorizeDevice,
    passkeySupported,
    enrollPasskeyDefault,
    approveDeviceWithPasskey,
  } = useCavos();

  const stellar = wallet !== null && wallet !== undefined && wallet.chain === "stellar" ? wallet : null;
  const needsDeviceApproval = walletStatus.needsDeviceApproval;

  // `needsDeviceApproval` is in the deps on purpose: the wallet object keeps its
  // identity while its status changes, so approving this device has to hand back
  // a new adapter for the session hook to notice it can sign now.
  const adapter = useMemo<WalletAdapter | null>(() => {
    if (stellar === null || needsDeviceApproval) return null;

    return {
      id: "cavos",
      name: "Cavos",
      // The vault signs inside an iframe whose bundled Stellar XDR stops at
      // `scvLedgerKeyNonce` (21). A footprint carrying `scvExecutableTag` (22)
      // fails there with "XDR Read Error: unknown ScValType member for value 22",
      // which is what an externally-executable contract puts in the footprint.
      maxScValType: 21,
      connect: async (): Promise<WalletConnection> => ({ address: stellar.address }),
      disconnect: async () => {
        logout();
      },
      signMessage: async (message: string): Promise<SignedMessage> => {
        const result = await stellar.signMessage(message);
        if (result.curve !== "ed25519") {
          throw new WalletError("UNSUPPORTED", `Cavos signed with ${result.curve}, expected ed25519`);
        }
        return { signature: toBase64(result.signature), publicKey: result.publicKey, scheme: "cavos" };
      },
      signTransaction: (xdr: string) => stellar.signXdr(xdr),
    };
  }, [stellar, logout, needsDeviceApproval]);

  return {
    adapter,
    address: stellar?.address ?? null,
    user: user ?? null,
    isAuthenticated,
    isLoading,
    needsDeviceApproval,
    hasPasskey: walletStatus.hasPasskey,
    passkeySupported,
    addPasskey: enrollPasskeyDefault,
    approveWithPasskey: approveDeviceWithPasskey,
    authorizeDevice,
    login: (provider: CavosOAuthProvider = "google") => login(provider),
    openModal: () => openModal(),
    logout: () => logout(),
  };
}
