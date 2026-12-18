"use client";

/**
 * Turns a connected Cavos wallet into an API session.
 *
 * Sign-in is a wallet signature over a server-issued challenge, so it has to run
 * once per address: a second call burns a nonce and asks the user to approve
 * twice. A module-level promise per address is what makes it once — a ref would
 * not survive StrictMode, which runs effects twice in development and would
 * leave the second run waiting on a sign-in it decided never to start.
 */
import { useCallback, useEffect, useState } from "react";
import { sessionStore, type Session } from "../session";
import { useStellarNetwork } from "../network";
import { signIn } from "../stellar/auth";
import type { WalletAdapter } from "../stellar/wallet";

export type CavosSessionStatus = "idle" | "signing-in" | "ready" | "error";

export interface CavosSessionState {
  status: CavosSessionStatus;
  session: Session | null;
  error: string | null;
  retry: () => void;
}

/** In-flight sign-ins, so concurrent mounts share one signature request. */
const inFlight = new Map<string, Promise<Session>>();

export function useCavosSession(adapter: WalletAdapter | null): CavosSessionState {
  const [status, setStatus] = useState<CavosSessionStatus>("idle");
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const network = useStellarNetwork();

  useEffect(() => {
    if (adapter === null) {
      setStatus("idle");
      setSession(null);
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        const { address } = await adapter.connect();
        if (cancelled) return;

        const existing = sessionStore.get();
        if (existing !== null && existing.address === address) {
          setSession(existing);
          setStatus("ready");
          return;
        }

        setStatus("signing-in");

        // Keyed by network too: the same address signs on both chains, and a
        // session earned on one says nothing about the other.
        const key = `${network}:${address}`;
        let pending = inFlight.get(key);
        if (pending === undefined) {
          pending = signIn(adapter);
          inFlight.set(key, pending);
          void pending.catch(() => inFlight.delete(key));
        }

        const granted = await pending;
        if (cancelled) return;
        setSession(granted);
        setStatus("ready");
        setError(null);
      } catch (cause) {
        if (cancelled) return;
        setStatus("error");
        setError(cause instanceof Error ? cause.message : "sign-in failed");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [adapter, attempt, network]);

  const retry = useCallback(() => {
    inFlight.clear();
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  return { status, session, error, retry };
}
