"use client";

import { useEffect, useMemo, useState } from "react";
import { zeroAddress, type Address } from "viem";
import { useReadContract } from "wagmi";
import { useNetwork } from "@/lib/network";
import { isHandleName, normalizeHandle, namesAbi } from "./names";

export type HandleLookup = {
  name: string;
  state: "idle" | "invalid" | "checking" | "found" | "missing";
  address?: Address;
  source?: "chain";
};

/**
 * Resolve `@name` against the deployed AevumNames registry only. There is no
 * demo fallback: an unclaimed handle reports `missing`, never an invented
 * address a connected wallet could pay for real.
 */
export function useHandleLookup(raw: string): HandleLookup {
  const { net } = useNetwork();
  const name = normalizeHandle(raw);
  const eligible = isHandleName(name);
  const [settled, setSettled] = useState(name);

  useEffect(() => {
    if (!eligible) {
      setSettled("");
      return;
    }
    const timer = setTimeout(() => setSettled(name), 220);
    return () => clearTimeout(timer);
  }, [name, eligible]);

  const { data, isFetching } = useReadContract({
    address: net.names,
    abi: namesAbi,
    functionName: "resolve",
    args: [settled],
    query: { enabled: Boolean(net.names && settled), staleTime: 30_000 },
  });

  return useMemo(() => {
    if (!eligible) {
      return raw.trim() ? { name, state: "invalid" } : { name: "", state: "idle" };
    }
    const settledName = settled === name;
    if (!settledName || (net.names && isFetching)) return { name, state: "checking" };

    if (data && data !== zeroAddress) {
      return { name, state: "found", address: data, source: "chain" };
    }

    return { name, state: "missing" };
  }, [raw, name, eligible, settled, isFetching, data, net.names]);
}
