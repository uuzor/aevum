"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { CavosProvider } from "@cavos/kit/react";
import { env } from "@/aevum/env";
import { useStellarNetwork } from "@/aevum/network";
import { WalletProvider } from "@/aevum/wallet/provider";

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Below the 15s balance poll, so polling stays the thing that
            // refreshes data and a remount does not stampede Horizon.
            staleTime: 10_000,
            // Both networks stay cached this long: switching back is instant.
            gcTime: 5 * 60_000,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );
  const network = useStellarNetwork();

  return (
    <QueryClientProvider client={queryClient}>
      {/* Cavos owns the embedded-wallet login modal and the OAuth callback.
          The app id is public by design; the API key stays server-side.

          No `socialRecovery` or `deviceApproval`: both are enclave features that
          must be enabled per environment in the Cavos dashboard first, and this
          app has them off — requesting them fails sign-in with
          `403 social_recovery_disabled` before a wallet exists. Turn them on in
          the dashboard before adding the flags back.

          `secureStep` is on because it is the only thing that makes a wallet
          usable away from the browser that created it: the kit's default is to
          never ask, and a wallet with no passkey and no enclave recovery cannot
          be restored anywhere else. */}
      <CavosProvider
        // Remounts on switch: the wallet holds the network it signs for.
        key={network}
        config={{
          appId: env.cavos.appId ?? undefined,
          chains: ["stellar"],
          network,
          appSalt: env.cavos.appSalt,
        }}
        modal={{ appName: "Aevum Pay", theme: "dark", secureStep: "optional" }}
      >
        {/* The kit's generic adapter context, unused by the app today: Cavos is
            reached through `useCavosAdapter`. Mounted so the export stays usable. */}
        <WalletProvider adapters={[]}>{children}</WalletProvider>
      </CavosProvider>
    </QueryClientProvider>
  );
}
