"use client";

import { useState } from "react";

export type StellarNetworkKey = "testnet" | "mainnet";

/**
 * Stellar network choice for the wallet.
 *
 * UI only: it does not yet move the Horizon endpoint, the network passphrase or
 * the Cavos network, so the rest of the app keeps reading the env-configured
 * network. Wire those before trusting the selection.
 */
export function StellarNetworkSwitch() {
  const [network, setNetwork] = useState<StellarNetworkKey>("testnet");

  return (
    <div className="pay-net-switch" role="radiogroup" aria-label="Stellar network">
      {(["testnet", "mainnet"] as const).map((key) => (
        <button
          key={key}
          type="button"
          role="radio"
          aria-checked={network === key}
          title={`Stellar ${key}`}
          onClick={() => setNetwork(key)}
        >
          <span className="dot" aria-hidden="true" />
          {key === "testnet" ? "Testnet" : "Mainnet"}
        </button>
      ))}
    </div>
  );
}
