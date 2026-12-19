"use client";

/**
 * Wallet state for the whole app: which adapter is connected, to what address,
 * and how to get in and out. Adapters are injected, so the app decides whether
 * Cavos, a local keypair, or both are available.
 *
 * The chosen adapter id is remembered in `localStorage` (not the session) so a
 * reload can attempt a silent reconnect; the session token itself stays in
 * `sessionStorage`, because it is short-lived.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { WalletError, type WalletAdapter } from "../stellar/wallet";

const STORAGE_KEY = "aevum.wallet";

export type WalletStatus = "disconnected" | "connecting" | "connected";

export interface WalletContextValue {
  adapters: WalletAdapter[];
  adapter: WalletAdapter | null;
  address: string | null;
  status: WalletStatus;
  error: string | null;
  connect: (adapterId?: string) => Promise<void>;
  disconnect: () => Promise<void>;
}

const WalletContext = createContext<WalletContextValue | null>(null);

export function WalletProvider({ adapters, children }: { adapters: WalletAdapter[]; children: ReactNode }) {
  const [adapter, setAdapter] = useState<WalletAdapter | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  const [status, setStatus] = useState<WalletStatus>("disconnected");
  const [error, setError] = useState<string | null>(null);

  const connect = useCallback(
    async (adapterId?: string) => {
      const target =
        adapterId === undefined ? adapters[0] : adapters.find((candidate) => candidate.id === adapterId);
      if (target === undefined) {
        setError(`no wallet adapter registered${adapterId === undefined ? "" : ` for "${adapterId}"`}`);
        return;
      }

      setStatus("connecting");
      setError(null);
      try {
        const connection = await target.connect();
        setAdapter(target);
        setAddress(connection.address);
        setStatus("connected");
        window.localStorage.setItem(STORAGE_KEY, target.id);
      } catch (cause) {
        setStatus("disconnected");
        setAdapter(null);
        setAddress(null);
        setError(cause instanceof WalletError ? cause.message : cause instanceof Error ? cause.message : "wallet connection failed");
      }
    },
    [adapters],
  );

  const disconnect = useCallback(async () => {
    try {
      await adapter?.disconnect();
    } finally {
      // Local state goes regardless: a failing wallet must not trap the user connected.
      setAdapter(null);
      setAddress(null);
      setStatus("disconnected");
      window.localStorage.removeItem(STORAGE_KEY);
    }
  }, [adapter]);

  // Silent reconnect, once. A wallet that refuses is simply signed out.
  useEffect(() => {
    const remembered = window.localStorage.getItem(STORAGE_KEY);
    if (remembered === null) return;
    if (!adapters.some((candidate) => candidate.id === remembered)) return;
    void connect(remembered);
    // Runs on mount only: reconnecting on every adapter list change would fight the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const value = useMemo<WalletContextValue>(
    () => ({ adapters, adapter, address, status, error, connect, disconnect }),
    [adapters, adapter, address, status, error, connect, disconnect],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletContextValue {
  const context = useContext(WalletContext);
  if (context === null) throw new Error("useWallet must be used inside <WalletProvider>");
  return context;
}
