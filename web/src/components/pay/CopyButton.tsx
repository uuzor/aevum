"use client";

import { useState } from "react";
import { CopyIcon } from "./icons";

type Copied = "idle" | "copied" | "failed";

/**
 * Clipboard writes need a secure context and a user gesture, and both can be
 * missing in a real browser, so a failure falls back to the old selection trick
 * rather than doing nothing.
 */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  }
}

export function CopyButton({
  value,
  label = "Copy",
  className = "pay-link",
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [state, setState] = useState<Copied>("idle");

  return (
    <>
      <button
        type="button"
        className={className}
        onClick={async () => {
          const ok = await copy(value);
          setState(ok ? "copied" : "failed");
          window.setTimeout(() => setState("idle"), 1800);
        }}
      >
        <CopyIcon size={15} />
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : label}
      </button>
      <span className="pay-sr" aria-live="polite">
        {state === "copied" ? "Address copied to the clipboard" : state === "failed" ? "Could not copy. Select the address and copy it by hand." : ""}
      </span>
    </>
  );
}
