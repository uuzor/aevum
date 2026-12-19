import type { CSSProperties } from "react";
import type { Contact } from "@/lib/pay/types";

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function Avatar({ contact, name, hue, size }: { contact?: Contact; name?: string; hue?: number; size?: number }) {
  const label = contact?.name ?? name ?? "?";
  const h = contact?.hue ?? hue ?? 218;
  const style = { "--h": h, ...(size ? { width: size, height: size } : {}) } as CSSProperties;
  return (
    <span className="pay-av" style={style} aria-hidden="true" title={label}>
      {initials(label)}
    </span>
  );
}
