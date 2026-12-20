"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  STELLAR_NETWORKS,
  setStellarNetwork,
  useStellarNetwork,
  type StellarNetwork,
} from "@/aevum/network";
import { CheckIcon, NetworkIcon } from "./icons";

const ORDER: StellarNetwork[] = ["testnet", "mainnet"];

/**
 * Stellar network choice. Reads and writes the shared store, so the whole data
 * layer moves with it; a network that is not enabled is shown but not
 * selectable, rather than hidden, so the gap is visible.
 *
 * Two shapes of the same control: the segmented pair while there is room, and
 * one icon button on a phone, where the header can only carry four things.
 */
export function StellarNetworkSwitch() {
  const network = useStellarNetwork();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pathname = usePathname();

  // The shell survives navigation, so the menu has to close itself.
  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (root.current !== null && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const activeLabel = STELLAR_NETWORKS[network].label;

  return (
    <>
      <div className="pay-net-switch" role="radiogroup" aria-label="Stellar network">
        {ORDER.map((key) => {
          const config = STELLAR_NETWORKS[key];
          return (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={network === key}
              disabled={!config.enabled}
              title={
                config.enabled
                  ? `Stellar ${config.label}`
                  : `${config.label} is not enabled yet: the API cannot tell its records apart from testnet's`
              }
              onClick={() => setStellarNetwork(key)}
            >
              <span className="dot" aria-hidden="true" />
              {config.label}
            </button>
          );
        })}
      </div>

      <div className="pay-net-compact" ref={root}>
        <button
          type="button"
          className="pay-ib sm"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`Stellar network: ${activeLabel}`}
          title={`Stellar ${activeLabel}`}
          onClick={() => setOpen((value) => !value)}
        >
          <NetworkIcon size={18} />
          <span className="pay-net-live" aria-hidden="true" />
        </button>

        {open && (
          <div className="pay-net-menu" role="menu" aria-label="Stellar network">
            {ORDER.map((key) => {
              const config = STELLAR_NETWORKS[key];
              return (
                <button
                  key={key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={network === key}
                  disabled={!config.enabled}
                  title={config.enabled ? undefined : `${config.label} is not enabled yet`}
                  onClick={() => {
                    setStellarNetwork(key);
                    setOpen(false);
                  }}
                >
                  <span className="dot" aria-hidden="true" />
                  {config.label}
                  {network === key && <CheckIcon size={15} />}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
