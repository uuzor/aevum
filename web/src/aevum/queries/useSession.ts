"use client";

import { useSyncExternalStore } from "react";
import { sessionStore, type Session } from "../session";

/** The signed-in session, or null. Re-renders on sign-in, refresh and sign-out. */
export function useSession(): Session | null {
  // The server never has a session: the token lives in sessionStorage.
  return useSyncExternalStore(sessionStore.subscribe, sessionStore.snapshot, () => null);
}
