"use client";

/**
 * Turns a connected Cavos wallet into an API session.
 *
 * Sign-in is a wallet signature over a server-issued challenge, so it has to run
 * once per address: a second call burns a nonce and asks the user to approve
 * twice. A module-level entry per address/network is what makes it once — a ref
 * would not survive StrictMode, which runs effects twice in development and would
 * leave the second run waiting on a sign-in it decided never to start.
 *
 * A failed attempt is deliberately kept. Re-running the effect because the kit
 * handed back a new adapter object, because ConnectPrompt remounted while
 * navigating, or because StrictMode ran twice must not start a second signature:
 * that is what burned the per-address nonce budget and turned the real error
 * into "too many requests". The user retries with the button; a new adapter
 * object alone does not re-sign.
 */
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api";
import { sessionStore, type Session } from "../session";
import { useStellarNetwork } from "../network";
import { signIn } from "../stellar/auth";
import type { WalletAdapter } from "../stellar/wallet";

export type CavosSessionStatus = "idle" | "signing-in" | "ready" | "error";

export interface CavosSessionState {
  status: CavosSessionStatus;
  session: Session | null;
  error: string | null;
  /**
   * Seconds left before a rate-limited attempt can succeed, or null when a
   * retry is allowed now. The UI disables "Try again" while this is counting
   * down, so a click cannot start another 429.
   */
  retryInSeconds: number | null;
  retry: () => void;
}

interface SignInEntry {
  promise: Promise<Session>;
  /** Set once it settles successfully; stays null while pending or failed. */
  session: Session | null;
}

/** In-flight sign-ins, so concurrent mounts share one signature request. */
const signIns = new Map<string, SignInEntry>();

function retryAfter(cause: unknown): number | null {
  if (!(cause instanceof ApiError) || cause.code !== "RATE_LIMITED") return null;
  const details = cause.details as { retryAfterSeconds?: unknown } | null | undefined;
  const seconds = details?.retryAfterSeconds;
  return typeof seconds === "number" && seconds > 0 ? Math.ceil(seconds) : null;
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : "sign-in failed";
}

/**
 * Sign in for a key, sharing one request per address/network.
 *
 * A rejected attempt stays in the map. Re-running the effect for the same key
 * then re-throws the same error instead of asking the wallet again; `retry` is
 * what clears it. An entry whose session is no longer the stored one (signed
 * out, or a fresh sign-in elsewhere) is replaced rather than reused.
 */
function signInForKey(key: string, sign: () => Promise<Session>): Promise<Session> {
  const existing = signIns.get(key);
  if (existing !== undefined) {
    if (existing.session !== null) {
      const current = sessionStore.get();
      if (current !== null && current.token === existing.session.token) {
        return Promise.resolve(existing.session);
      }
      signIns.delete(key);
    } else {
      // Pending, or already failed. Await it either way: a failure surfaces
      // without a new request, and a pending one is shared with the other
      // component that started it.
      return existing.promise;
    }
  }

  const pending = sign();
  const entry: SignInEntry = { promise: pending, session: null };
  signIns.set(key, entry);
  void pending.then(
    (granted) => {
      if (signIns.get(key) === entry) entry.session = granted;
    },
    () => {
      // Intentionally kept: a re-run must not re-fire. retry() deletes it.
    },
  );
  return pending;
}

export function useCavosSession(
  adapter: WalletAdapter | null,
  address: string | null,
): CavosSessionState {
  const [status, setStatus] = useState<CavosSessionStatus>("idle");
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retryAfterSeconds, setRetryAfterSeconds] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const network = useStellarNetwork();

  // The effect re-runs when the kit hands back a new adapter object, but the
  // entry cache means that is not a new signature: a resolved entry reuses the
  // stored session, a pending one is shared, and a rejected one only re-surfaces
  // its error. Only a wallet with no session and no entry asks the wallet to
  // sign, which is what keeps an unstable adapter from burning nonces.
  useEffect(() => {
    if (adapter === null || address === null) {
      setStatus("idle");
      setSession(null);
      setError(null);
      setRetryAfterSeconds(null);
      setSecondsLeft(null);
      return;
    }

    let cancelled = false;
    const key = `${network}:${address}`;

    void (async () => {
      // A reload keeps the token in sessionStorage: do not ask the wallet to
      // sign again just because the effect re-ran.
      const current = sessionStore.get();
      if (current !== null && current.address === address) {
        if (cancelled) return;
        setSession(current);
        setStatus("ready");
        setError(null);
        setRetryAfterSeconds(null);
        setSecondsLeft(null);
        return;
      }

      try {
        const granted = await signInForKey(key, () => signIn(adapter));
        if (cancelled) return;
        setSession(granted);
        setStatus("ready");
        setError(null);
        setRetryAfterSeconds(null);
        setSecondsLeft(null);
      } catch (cause) {
        if (cancelled) return;
        setStatus("error");
        setError(message(cause));
        setRetryAfterSeconds(retryAfter(cause));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [adapter, address, network, attempt]);

  // Count down the window the server gave us, so the button can gate itself.
  useEffect(() => {
    if (retryAfterSeconds === null) {
      setSecondsLeft(null);
      return;
    }
    setSecondsLeft(retryAfterSeconds);
    if (retryAfterSeconds <= 0) return;
    const id = setInterval(() => {
      setSecondsLeft((left) => (left === null ? null : left > 0 ? left - 1 : 0));
    }, 1000);
    return () => clearInterval(id);
  }, [retryAfterSeconds]);

  const retry = useCallback(() => {
    // Drop only this wallet's entry. Clearing every key would cancel a sign-in
    // another mounted component is sharing.
    if (address !== null) signIns.delete(`${network}:${address}`);
    setError(null);
    setRetryAfterSeconds(null);
    setSecondsLeft(null);
    setAttempt((n) => n + 1);
  }, [address, network]);

  return { status, session, error, retryInSeconds: secondsLeft, retry };
}
