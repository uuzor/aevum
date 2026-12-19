"use client";

import { usePay } from "@/lib/pay/store";
import { MoonIcon, SunIcon } from "./icons";

/**
 * The choice lives on `<html data-pay-theme>` so that the pages without the pay
 * shell (send, bank, receive) flip with it, and the inline script in the root
 * layout applies it before the first paint.
 */
export function ThemeToggle() {
  const { theme, setTheme } = usePay();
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
