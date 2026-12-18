"use client";

import { useState } from "react";

export type StellarNetworkKey = "testnet" | "mainnet";

const LABEL: Record<StellarNetworkKey, string> = {
  testnet: "Testnet",
  mainnet: "Main",
};

/**
 * Stellar network choice, as the same quiet pill the old network indicator used.
 *
 * UI only: it does not yet move the Horizon endpoint, the network passphrase or
 * the Cavos network, so the rest of the app keeps reading the env-configured
 * network. Wire those before trusting the selection.
 */
export function StellarNetworkSwitch() {
  const [network, setNetwork] = useState<StellarNetworkKey>("testnet");
  const next: StellarNetworkKey = network === "testnet" ? "mainnet" : "testnet";

  return (
    <button
      type="button"
      className="pay-net is-switch"
      onClick={() => setNetwork(next)}
      title={`Stellar ${network} — switch to ${next}`}
      aria-label={`Stellar network: ${LABEL[network]}. Switch to ${LABEL[next]}.`}
    >
      <span className="dot" aria-hidden="true" />
      {LABEL[network]}
    </button>
  );
}
