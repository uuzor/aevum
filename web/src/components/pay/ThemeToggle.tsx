"use client";

import { useEffect, useState } from "react";
import { MoonIcon, SunIcon } from "./icons";

type Theme = "light" | "dark";

const STORAGE_KEY = "aevum-pay-theme";

/**
 * The choice lives on `<html data-pay-theme>` so that the pages without the pay
 * shell (send, bank, receive) flip with it, and the inline script in the root
 * layout applies it before the first paint. This hook only follows that
 * decision and writes the next one.
 */
function usePayTheme() {
  const [theme, setThemeState] = useState<Theme>("dark");

  useEffect(() => {
    const applied = document.documentElement.dataset.payTheme;
    if (applied === "light" || applied === "dark") setThemeState(applied);
  }, []);

  const setTheme = (next: Theme) => {
    setThemeState(next);
    document.documentElement.dataset.payTheme = next;
    window.localStorage.setItem(STORAGE_KEY, next);
  };

  return { theme, setTheme };
}

export function ThemeToggle() {
  const { theme, setTheme } = usePayTheme();
  const next = theme === "light" ? "dark" : "light";

  return (
    <button
      type="button"
      className="pay-ib sm"
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      aria-pressed={theme === "light"}
      onClick={() => setTheme(next)}
    >
      {theme === "light" ? <MoonIcon size={18} /> : <SunIcon size={18} />}
    </button>
  );
}
