"use client";

import { erc20Abi, TUSD8_ADDRESS } from "@aevum-kit/aevum";
import { useState } from "react";
import { formatUnits, parseAbi, parseUnits, zeroAddress, type Address, type Hash } from "viem";
import { useAccount, usePublicClient, useReadContract, useWriteContract } from "wagmi";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { InfoIcon } from "@/components/pay/icons";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";
import { shortAddress } from "@/lib/pay/format";

const namesAbi = parseAbi([
  "function idOf(string) pure returns (uint256)",
  "function ownerOf(uint256) view returns (address)",
  "function resolve(string) view returns (address)",
  "function approve(address spender, uint256 tokenId)",
]);
const marketAbi = parseAbi([
  "function list(uint256 tokenId, uint256 price)",
  "function buy(uint256 tokenId)",
  "function cancel(uint256 tokenId)",
  "function listingOf(uint256 tokenId) view returns (address seller, uint256 price, bool active)",
]);
const registryAbi = parseAbi([
  "function accountOf(address tokenContract, uint256 tokenId, uint256 salt, address implementation, uint256 chainId) view returns (address)",
]);

export default function MarketPage() {
  const { net } = useNetwork();
  const { address, isConnected } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient({ chainId: net.chain.id });

  const [rawName, setRawName] = useState("");
  const [rawPrice, setRawPrice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const name = rawName.trim().toLowerCase().replace(/^@+/, "");
  const nameValid = /^[a-z0-9-]{3,20}$/.test(name);
  const price = Number.parseFloat(rawPrice);
  const priceValid = Number.isFinite(price) && price > 0;
  const configured = Boolean(net.names && net.market);
  const token: Address | undefined = net.key === "local" ? undefined : TUSD8_ADDRESS;

  const idRead = useReadContract({
    address: net.names,
    abi: namesAbi,
    functionName: "idOf",
    args: [name],
    query: { enabled: Boolean(net.names && nameValid) },
  });
  const tokenId = idRead.data;

  const ownerRead = useReadContract({
    address: net.names,
    abi: namesAbi,
    functionName: "ownerOf",
    args: tokenId !== undefined ? [tokenId] : undefined,
    query: { enabled: tokenId !== undefined },
  });
  const handleOwner = ownerRead.data && ownerRead.data !== zeroAddress ? ownerRead.data : undefined;

  const listingRead = useReadContract({
    address: net.market,
    abi: marketAbi,
    functionName: "listingOf",
    args: tokenId !== undefined ? [tokenId] : undefined,
    query: { enabled: Boolean(net.market && tokenId !== undefined) },
  });
  const listing = listingRead.data;
  const isListed = Boolean(listing?.[2]);
  const seller = listing?.[0];
  const listPrice = listing?.[1];

  const tbaRead = useReadContract({
    address: net.tbaRegistry,
    abi: registryAbi,
    functionName: "accountOf",
    args: tokenId !== undefined && net.names ? [net.names, tokenId, 0n, zeroAddress, BigInt(net.chain.id)] : undefined,
    query: { enabled: Boolean(net.tbaRegistry && tokenId !== undefined) },
  });
  const tba = tbaRead.data;

  const tbaBalance = useReadContract({
    address: token,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: tba ? [tba] : undefined,
    query: { enabled: Boolean(token && tba) },
  });

  const mine = Boolean(address && handleOwner && address.toLowerCase() === handleOwner.toLowerCase());
  const myListing = Boolean(address && seller && address.toLowerCase() === seller.toLowerCase());

  const run = async (label: string, steps: (() => Promise<Hash>)[]) => {
    setBusy(label);
    setError(null);
    setDone(null);
    try {
      let hash: Hash | undefined;
      for (const step of steps) {
        hash = await step();
        if (client) await client.waitForTransactionReceipt({ hash });
      }
      setDone(label === "Listing" ? "Listed. The handle is escrowed in the marketplace until it sells or you cancel."
        : label === "Buying" ? "Bought. The handle — and control of its token-bound account — is yours now."
        : "Listing cancelled. The handle is back in your wallet.");
      void listingRead.refetch();
      void ownerRead.refetch();
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusy(null);
    }
  };

  if (!configured) {
    return (
      <>
        <div className="pay-page-title">
          <h1>Handle market</h1>
        </div>
        <section className="pay-card">
          <h2 style={{ fontSize: 19, fontWeight: 600 }}>Not configured on this network</h2>
          <p className="pay-sub" style={{ marginTop: 8 }}>
            Set <span className="pay-kbd">NEXT_PUBLIC_MARKETPLACE_{net.key.toUpperCase()}</span> and{" "}
            <span className="pay-kbd">NEXT_PUBLIC_NAMES_{net.key.toUpperCase()}</span> in <span className="pay-kbd">web/.env.local</span>{" "}
            to point this page at your deployments.
          </p>
        </section>
      </>
    );
  }

  return (
    <>
      <div className="pay-page-title">
        <h1>Handle market</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Buy and sell @{nameValid ? name : "handle"} names in tUSD8. Whoever owns the handle controls its
          token-bound account — and any funds held there.
        </p>
      </div>

      <section className="pay-card" aria-label="Handle lookup">
        <div className="pay-field">
          <label className="pay-eyebrow" htmlFor="handle">
            Handle
          </label>
          <input
            id="handle"
            className="pay-input"
            value={rawName}
            onChange={(event) => setRawName(event.target.value)}
            placeholder="@ada"
            autoCapitalize="none"
            autoCorrect="off"
          />
        </div>

        {nameValid && tokenId !== undefined && (
          <div className="pay-rows" style={{ marginTop: 16 }}>
            <div className="r">
              <span>Owner</span>
              <b className="pay-addr">{handleOwner ? shortAddress(handleOwner) : isListed ? "In marketplace escrow" : "Unclaimed"}</b>
            </div>
            {isListed && listPrice !== undefined && (
              <div className="r">
                <span>Price</span>
                <b>{`${formatUnits(listPrice, 6)} tUSD8`}</b>
              </div>
            )}
            {tba && (
              <div className="r">
                <span>Token-bound account</span>
                <b className="pay-addr">{shortAddress(tba)}</b>
              </div>
            )}
            {tba && tbaBalance.data !== undefined && (
              <div className="r">
                <span>Held by the account</span>
                <b>{`${formatUnits(tbaBalance.data, 6)} tUSD8`}</b>
              </div>
            )}
          </div>
        )}

        {!isConnected ? (
          <div style={{ marginTop: 18 }}>
            <ConnectWalletButton wide label="Connect wallet" />
          </div>
        ) : isListed ? (
          myListing ? (
            <button
              type="button"
              className="pay-btn dark wide"
              style={{ marginTop: 18 }}
              disabled={Boolean(busy)}
              onClick={() =>
                void run("Cancelling", [() => writeContractAsync({ address: net.market!, abi: marketAbi, functionName: "cancel", args: [tokenId!], chainId: net.chain.id })])
              }
            >
              {busy === "Cancelling" ? "Cancelling…" : "Cancel listing"}
            </button>
          ) : (
            <button
              type="button"
              className="pay-btn blue wide"
              style={{ marginTop: 18 }}
              disabled={Boolean(busy) || !token}
              onClick={() =>
                void run("Buying", [
                  () =>
                    writeContractAsync({
                      address: token!,
                      abi: erc20Abi,
                      functionName: "approve",
                      args: [net.market!, listPrice!],
                      chainId: net.chain.id,
                    }),
                  () => writeContractAsync({ address: net.market!, abi: marketAbi, functionName: "buy", args: [tokenId!], chainId: net.chain.id }),
                ])
              }
            >
              {busy === "Buying" ? "Waiting for signature…" : `Buy for ${listPrice !== undefined ? formatUnits(listPrice, 6) : "…"} tUSD8`}
            </button>
          )
        ) : mine && tokenId !== undefined ? (
          <>
            <div className="pay-field" style={{ marginTop: 18 }}>
              <label className="pay-eyebrow" htmlFor="price">
                Listing price (tUSD8)
              </label>
              <input
                id="price"
                className="pay-input"
                inputMode="decimal"
                value={rawPrice}
                onChange={(event) => setRawPrice(event.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="10.00"
              />
            </div>
            <button
              type="button"
              className="pay-btn blue wide"
              style={{ marginTop: 12 }}
              disabled={Boolean(busy) || !priceValid}
              onClick={() =>
                void run("Listing", [
                  () =>
                    writeContractAsync({
                      address: net.names!,
                      abi: namesAbi,
                      functionName: "approve",
                      args: [net.market!, tokenId],
                      chainId: net.chain.id,
                    }),
                  () =>
                    writeContractAsync({
                      address: net.market!,
                      abi: marketAbi,
                      functionName: "list",
                      args: [tokenId, parseUnits(rawPrice, 6)],
                      chainId: net.chain.id,
                    }),
                ])
              }
            >
              {busy === "Listing" ? "Waiting for signatures…" : "List this handle"}
            </button>
          </>
        ) : null}

        {done && (
          <p style={{ marginTop: 14, textAlign: "center", fontSize: 13 }} role="status">
            {done}
          </p>
        )}
        {error && (
          <p style={{ marginTop: 14, textAlign: "center", fontSize: 13, color: "var(--pay-down)" }} role="alert">
            {error}
          </p>
        )}
      </section>

      <div className="pay-note-card">
        <InfoIcon size={18} />
        <p>
          <b>Buying a handle buys its wallet.</b> Each handle can have an ERC-6551 token-bound account whose
          funds are controlled by whoever owns the NFT. Check the account balance above before you pay — and
          if you sell a handle, move its account funds out first.
        </p>
      </div>
    </>
  );
}
