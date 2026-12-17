"use client";

import { useState } from "react";
import { CopyIcon } from "./icons";

export function CopyButton({
  value,
  label = "Copy",
  className = "pay-link",
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        } catch {
          setCopied(false);
        }
      }}
    >
      <CopyIcon size={15} />
      {copied ? "Copied" : label}
    </button>
  );
}
