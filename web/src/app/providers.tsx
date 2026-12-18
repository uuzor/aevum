"use client";

import "@rainbow-me/rainbowkit/styles.css";
import { RainbowKitProvider, darkTheme } from "@rainbow-me/rainbowkit";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { CavosProvider } from "@cavos/kit/react";
import { env } from "@/aevum/env";
import { WalletProvider } from "@/aevum/wallet/provider";
import { NetworkProvider, useNetwork } from "@/lib/network";
import { wagmiConfig } from "@/lib/wagmi";

const theme = darkTheme({ accentColor: "#0257FF", borderRadius: "medium" });

/** Connect the wallet straight to the network picked in the header, not always the first one. */
function RainbowKit({ children }: { children: ReactNode }) {
  const { net } = useNetwork();
  return (
    <RainbowKitProvider initialChain={net.chain} locale="en-US" theme={theme} appInfo={{ appName: "Aevum Pay" }}>
      {children}
    </RainbowKitProvider>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        {/* Cavos owns the embedded-wallet login modal and the OAuth callback.
            The app id is public by design; the API key stays server-side. */}
        <CavosProvider
          config={{
            appId: env.cavos.appId ?? undefined,
            chains: ["stellar"],
            network: env.cavos.network,
            appSalt: env.cavos.appSalt,
            socialRecovery: true,
            deviceApproval: "enclave",
          }}
          modal={{ appName: "Aevum Pay", theme: "dark" }}
        >
        <NetworkProvider>
          {/* Stellar wallet state. Empty until the Cavos port is implemented, so
              screens can call useWallet() without a connect button appearing. */}
          <WalletProvider adapters={[]}>
            <RainbowKit>{children}</RainbowKit>
          </WalletProvider>
        </NetworkProvider>
        </CavosProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
