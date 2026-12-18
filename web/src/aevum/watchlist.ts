"use client";

/**
 * Tokens pinned by hand, kept in this browser only.
 *
 * Nothing here is authoritative: the chain already says what you hold. This is a
 * list of `code + issuer` pairs that only decides what the list draws, so it can
 * live in localStorage without a server or a session.
 */
import { useCallback, useEffect, useState } from "react";

export interface WatchEntry {
  code: string;
  issuer: string;
}

const KEY = "aevum.watchlist.v1";
const CHANGED = "aevum:watchlist";

function same(left: WatchEntry, right: WatchEntry): boolean {
  return left.code === right.code && left.issuer === right.issuer;
}

function read(): WatchEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is WatchEntry =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as WatchEntry).code === "string" &&
        typeof (entry as WatchEntry).issuer === "string",
    );
  } catch {
    // A corrupted value is the same as no value: the list is a convenience.
    return [];
  }
}

function write(entries: WatchEntry[]): void {
  window.localStorage.setItem(KEY, JSON.stringify(entries));
  // storage events never fire in the tab that wrote, so tell ourselves.
  window.dispatchEvent(new Event(CHANGED));
}

export function useWatchlist() {
  const [entries, setEntries] = useState<WatchEntry[]>([]);

  useEffect(() => {
    setEntries(read());
    const sync = () => setEntries(read());
    window.addEventListener(CHANGED, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(CHANGED, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const add = useCallback((entry: WatchEntry) => {
    if (read().some((existing) => same(existing, entry))) return;
    write([...read(), entry]);
  }, []);

  const remove = useCallback((entry: WatchEntry) => {
    write(read().filter((existing) => !same(existing, entry)));
  }, []);

  const has = useCallback(
    (entry: WatchEntry) => entries.some((existing) => same(existing, entry)),
    [entries],
  );

  return { entries, add, remove, has };
}
