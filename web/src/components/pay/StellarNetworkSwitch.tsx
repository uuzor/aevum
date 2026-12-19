"use client";

import {
  STELLAR_NETWORKS,
  setStellarNetwork,
  useStellarNetwork,
  type StellarNetwork,
} from "@/aevum/network";

const ORDER: StellarNetwork[] = ["testnet", "mainnet"];

/**
 * Stellar network choice. Reads and writes the shared store, so the whole data
 * layer moves with it; a network that is not enabled is shown but not
 * selectable, rather than hidden, so the gap is visible.
 */
export function StellarNetworkSwitch() {
  const network = useStellarNetwork();

  return (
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
  );
}
