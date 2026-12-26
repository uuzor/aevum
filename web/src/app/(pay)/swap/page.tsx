"use client";

/**
 * The swap screen: one widget, quoted live, signed by the wallet.
 *
 * The number in "You receive" is a quote from path finding, not an estimate. It
 * refreshes on its own, and the transaction carries a floor 1% under it, so a
 * fill that moved after the quote fails loudly instead of quietly paying more.
 */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import { formatAmount, parseAmount, toDecimalString } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount, useFeeStats } from "@/aevum/queries/useChain";
import { useAddTrustline, useExecuteSwap, useSwapQuote } from "@/aevum/queries/usePayments";
import { useTokenPrice } from "@/aevum/queries/usePrices";
import { findBalance, hasTrustline, nativeReserve, sameAsset, type AssetRef } from "@/aevum/stellar/account";
import { identify } from "@/aevum/stellar/catalog";
import { describeHorizonError } from "@/aevum/stellar/execute";
import type { SwapResult } from "@/aevum/stellar/swap";
import { WalletError } from "@/aevum/stellar/wallet";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { AlertIcon, ArrowUpRight, CheckIcon, ChevronDown, SwapIcon } from "@/components/pay/icons";
import { SwapAssetSheet, type HeldAsset } from "@/components/pay/SwapAssetSheet";
import { TokenLogo } from "@/components/pay/TokenLogo";

const SLIPPAGE_BPS = 100;
const AMOUNT_SHAPE = /^\d*\.?\d{0,7}$/;

const trim = (text: string) => (text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text);
const usd = (value: number | null) =>
  value === null || !Number.isFinite(value)
    ? null
    : `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const rateText = (value: number) =>
  value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 });

export default function SwapPage() {
  const net = networkConfig(useStellarNetwork());
  const {
    adapter,
    address,
    isAuthenticated,
    openModal,
    needsDeviceApproval,
    hasPasskey,
    passkeySupported,
    approveWithPasskey,
  } = useCavosAdapter();
  const account = useAccount(isAuthenticated ? address : null);
  const fees = useFeeStats();
  const execute = useExecuteSwap({ wallet: adapter, address });
  const trustline = useAddTrustline({ wallet: adapter, address });

  const [send, setSend] = useState<AssetRef | null>(null);
  const [receive, setReceive] = useState<AssetRef | null>({ code: net.usdc.code, issuer: net.usdc.issuer });
  const [raw, setRaw] = useState("");
  const [picking, setPicking] = useState<"send" | "receive" | null>(null);
  const [result, setResult] = useState<SwapResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // The dollar leg is where a swap starts, and it changes with the network.
  useEffect(() => {
    setReceive({ code: net.usdc.code, issuer: net.usdc.issuer });
  }, [net.usdc.code, net.usdc.issuer]);

  const amount = useMemo(() => {
    try {
      return raw.trim() === "" ? null : parseAmount(raw);
    } catch {
      return null;
    }
  }, [raw]);

  const held = useMemo<HeldAsset[]>(
    () => (account.data?.balances ?? []).map((entry) => ({ asset: entry.asset, balance: entry.balance })),
    [account.data],
  );

  const balanceOf = (asset: AssetRef | null) => (account.data === undefined ? 0n : findBalance(account.data, asset));

  const fee = fees.data?.recommended;
  const reserve = nativeReserve(account.data?.subentryCount ?? 0);
  const spendable = useMemo(() => {
    if (send !== null) return balanceOf(send);
    // Two fees of headroom, not one: a MAX that leaves the account at exactly
    // its reserve cannot pay for the next transaction, which is a trap.
    const left = balanceOf(null) - reserve - (fee ?? 0n) * 2n;
    return left > 0n ? left : 0n;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- balanceOf reads the same state
  }, [send, account.data, fee, reserve]);

  const sameSide = sameAsset(send, receive);
  const amountText = amount !== null && amount > 0n ? toDecimalString(amount) : "";
  const quote = useSwapQuote({
    send,
    receive,
    sendAmount: amountText,
    slippageBps: SLIPPAGE_BPS,
    enabled: amountText !== "" && !sameSide,
    maxScValType: adapter?.maxScValType,
  });

  const sendPrice = useTokenPrice(send);
  const receivePrice = useTokenPrice(receive);

  const quoted = quote.data ?? null;
  const rate =
    quoted === null || Number(quoted.sendAmount) <= 0
      ? null
      : Number(quoted.expectedReceive) / Number(quoted.sendAmount);
  const midRate =
    sendPrice.price !== null && receivePrice.price !== null && receivePrice.price > 0
      ? sendPrice.price / receivePrice.price
      : null;
  // The mid comes from the SDEX, so it only means something on the SDEX leg: against an
  // Aquarius fill it would report a venue spread as a bad price.
  const impact =
    quoted?.engine === "aquarius" || rate === null || midRate === null || midRate <= 0
      ? null
      : ((midRate - rate) / midRate) * 100;

  const needsTrustline = receive !== null && account.data !== undefined && !hasTrustline(account.data, receive);
  const overSpend = amount !== null && amount > spendable;
  const unverified = [send, receive].filter((asset) => asset !== null && !identify(asset).verified);

  const sendCode = send?.code ?? "XLM";
  const receiveCode = receive?.code ?? "XLM";
  const payUsd = amount !== null && sendPrice.price !== null ? usd(Number(amountText) * sendPrice.price) : null;
  const getUsd =
    quoted !== null && receivePrice.price !== null
      ? usd(Number(quoted.expectedReceive) * receivePrice.price)
      : null;
  const route =
    quoted === null
      ? null
      : quoted.engine === "aquarius"
        ? `${sendCode} → ${receiveCode} · Aquarius`
        : [sendCode, ...quoted.path.map((hop) => hop?.code ?? "XLM"), receiveCode].join(" → ");
  const feeRow = quoted === null || quoted.feeBps === 0 ? null : quoted;
  const feeUsd = feeRow === null || receivePrice.price === null ? null : usd(Number(feeRow.fee) * receivePrice.price);
  const explorer = `https://stellar.expert/explorer/${net.key === "mainnet" ? "public" : "testnet"}/tx/${result?.hash ?? ""}`;

  const submit = async () => {
    if (adapter === null || address === null || amount === null) return;
    setError(null);
    setNote(null);
    try {
      const swapped = await execute.mutateAsync({
        send,
        receive,
        sendAmount: amount,
        slippageBps: SLIPPAGE_BPS,
        engine: quoted?.engine ?? "sdex",
      });
      setResult(swapped);
    } catch (cause) {
      setError(
        cause instanceof WalletError && cause.code === "REJECTED"
          ? "You cancelled the signature. Nothing left your wallet."
          : describeHorizonError(cause),
      );
    }
  };

  // A device is approved by a passkey the wallet already carries; with none
  // there is nothing here to unlock, so the CTA says so instead of failing.
  const canApproveDevice = hasPasskey && passkeySupported;

  const approveDevice = async () => {
    setError(null);
    try {
      await approveWithPasskey();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "this device could not be approved");
    }
  };

  const addTrustline = async () => {
    if (receive === null) return;
    setError(null);
    try {
      await trustline.mutateAsync({ asset: receive });
      setNote(`Trustline opened for ${receive.code}. 0.5 XLM now sits in the reserve.`);
    } catch (cause) {
      setError(describeHorizonError(cause));
    }
  };

  const flip = () => {
    if (sameSide) return;
    setSend(receive);
    setReceive(send);
    setError(null);
  };

  const setMax = () => {
    if (spendable <= 0n) return;
    setRaw(trim(toDecimalString(spendable)));
  };

  if (result !== null) {
    const received = trim(toDecimalString(result.received));
    const sent = trim(toDecimalString(result.sent));
    const filled = Number(result.received) / Number(result.sent);
    return (
      <main className="pay-focus">
        <section className="pay-card" aria-label="Swap complete" style={{ width: "100%", maxWidth: 460 }}>
          <div className="pay-receipt">
            <div className="pay-ring">
              <span className="ok">
                <CheckIcon size={26} />
              </span>
            </div>
            <h1>Swapped</h1>
            <div className="big">
              {received} {receiveCode}
            </div>
            <p className="meta">
              for {sent} {sendCode} · ledger {result.ledger}
            </p>

            <div className="pay-rows">
              <div className="r">
                Minimum received <b>{trim(result.quote.minimumReceive)} {receiveCode}</b>
              </div>
              <div className="r">
                Rate <b>1 {sendCode} = {rateText(filled)} {receiveCode}</b>
              </div>
              <div className="r">
                Network fee <b>{fee === undefined ? "—" : trim(toDecimalString(fee))} XLM</b>
              </div>
              <div className="r">
                Transaction{" "}
                <b>
                  <a href={explorer} target="_blank" rel="noreferrer">
                    {result.hash.slice(0, 8)}… <ArrowUpRight size={13} />
                  </a>
                </b>
              </div>
            </div>

            <div className="pay-receipt acts">
              <button
                type="button"
                className="pay-btn ghost"
                onClick={() => {
                  setResult(null);
                  setRaw("");
                  setError(null);
                  setNote(null);
                }}
              >
                Swap again
              </button>
              <Link className="pay-btn blue" href="/activity">
                View activity
              </Link>
            </div>
          </div>
        </section>
      </main>
    );
  }

  const busy = execute.isPending || trustline.isPending;
  let ctaLabel = "Swap";
  let ctaDisabled = false;
  let ctaAction: () => void = () => void submit();
  let ctaClass = "pay-btn blue";

  if (!isAuthenticated) {
    ctaLabel = "Sign in to swap";
    ctaAction = () => openModal();
  } else if (needsDeviceApproval && canApproveDevice) {
    ctaLabel = "Approve this device to swap";
    ctaClass = "pay-btn ghost";
    ctaAction = () => void approveDevice();
  } else if (needsDeviceApproval) {
    ctaLabel = "This wallet signs on another device";
    ctaDisabled = true;
    ctaClass = "pay-btn ghost";
  } else if (sameSide) {
    ctaLabel = "Pick two different assets";
    ctaDisabled = true;
  } else if (amount === null || amount === 0n) {
    ctaLabel = "Enter an amount";
    ctaDisabled = true;
  } else if (overSpend) {
    ctaLabel = `Not enough ${sendCode}`;
    ctaDisabled = true;
  } else if (needsTrustline) {
    ctaLabel = trustline.isPending ? "Opening trustline…" : `Add ${receiveCode} trustline`;
    ctaClass = "pay-btn ghost";
    ctaAction = () => void addTrustline();
  } else if (quote.isError) {
    ctaLabel = "No market for this pair";
    ctaDisabled = true;
  } else if (quoted === null) {
    ctaLabel = "Quoting…";
    ctaDisabled = true;
  } else if (execute.isPending) {
    ctaLabel = "Swapping…";
    ctaDisabled = true;
  }

  const balanceLabel = (asset: AssetRef | null) =>
    isAuthenticated && account.data !== undefined ? formatAmount(balanceOf(asset)) : "—";

  const assetChip = (asset: AssetRef | null, side: "send" | "receive") => (
    <button
      type="button"
      className="swap-asset"
      onClick={() => setPicking(side)}
      aria-label={side === "send" ? "Choose the asset to pay with" : "Choose the asset to receive"}
    >
      <TokenLogo asset={asset} size={26} />
      <span>{asset?.code ?? "XLM"}</span>
      <ChevronDown size={14} />
    </button>
  );

  return (
    <main className="pay-focus">
      <section className="pay-card swap-card" aria-label="Swap" style={{ width: "100%", maxWidth: 460 }}>
        <div className="pay-head">
          <h1>Swap</h1>
          <span className="pay-eyebrow" style={{ marginLeft: "auto" }}>
            {net.label}
          </span>
        </div>
        <p className="pay-sub">
          {quoted?.engine === "aquarius"
            ? "Routed through the Aquarius AMMs. Your wallet signs; the route fills."
            : "A path payment on the Stellar DEX. Your wallet signs; the book fills."}
        </p>

        <div className="swap-box">
          <div className="swap-box-top">
            <span>You pay</span>
            <span className="swap-bal">
              {balanceLabel(send)}
              <button type="button" onClick={setMax} aria-label={`Use the whole ${sendCode} balance`}>
                MAX
              </button>
            </span>
          </div>
          <div className="swap-line">
            <input
              className="swap-amt"
              inputMode="decimal"
              value={raw}
              onChange={(event) => {
                const next = event.target.value.replace(/,/g, "").replace(/[^0-9.]/g, "");
                if (AMOUNT_SHAPE.test(next)) setRaw(next);
              }}
              placeholder="0.00"
              aria-label={`Amount in ${sendCode}`}
              autoComplete="off"
            />
            {assetChip(send, "send")}
          </div>
          <div className="swap-usd">{payUsd ?? `Enter an amount in ${sendCode}`}</div>
        </div>

        <button type="button" className="pay-swap" onClick={flip} aria-label="Swap the two assets">
          <SwapIcon size={16} />
        </button>

        <div className="swap-box">
          <div className="swap-box-top">
            <span>You receive</span>
            <span className="swap-bal">{balanceLabel(receive)}</span>
          </div>
          <div className="swap-line">
            <div className="swap-amt ro" aria-live="polite">
              {quoted === null ? "0.00" : trim(quoted.expectedReceive)}
            </div>
            {assetChip(receive, "receive")}
          </div>
          <div className="swap-usd">
            {getUsd ??
              (quote.isError
                ? "No route for this pair right now"
                : quoted?.engine === "aquarius"
                  ? "Quoted live from Aquarius"
                  : "Quoted live from Horizon")}
          </div>
        </div>

        {unverified.length > 0 ? (
          <div className="swap-warn" role="alert">
            <AlertIcon size={16} />
            <span>
              {unverified.map((asset) => asset?.code ?? "XLM").join(" and ")} is not in the verified catalog.
              Anyone can issue an asset with any code, and a swap into an impostor cannot be undone.
            </span>
          </div>
        ) : null}

        {impact !== null && Math.abs(impact) >= 3 ? (
          <div className="swap-warn" role="status">
            <AlertIcon size={16} />
            <span>
              {impact > 0
                ? `This fill is ${Math.abs(impact).toFixed(1)}% below the mid price — the book is thin at this size.`
                : `This fill is ${Math.abs(impact).toFixed(1)}% above the mid price, which means resting offers are stale. Take it or leave it; there is no better route right now.`}
            </span>
          </div>
        ) : null}

        {needsDeviceApproval && !canApproveDevice ? (
          <div className="swap-warn" role="status">
            <AlertIcon size={16} />
            <span>
              This wallet has no passkey, so only the browser that created it can sign. Open it there, add a
              passkey from the account menu, then approve this device — nothing can be swapped from here
              until then.
            </span>
          </div>
        ) : null}

        {note !== null ? (
          <p className="pay-hint" role="status" style={{ marginTop: 12 }}>
            {note}
          </p>
        ) : null}

        {error !== null ? (
          <p className="pay-hint bad" role="alert" style={{ marginTop: 12 }}>
            {error}
          </p>
        ) : null}

        <div className="pay-details">
          <div className="d-row">
            <span>Rate</span>
            <b>
              {rate === null ? "—" : `1 ${sendCode} = ${rateText(rate)} ${receiveCode}`}
              {quote.isFetching && quoted !== null ? " · updating" : ""}
            </b>
          </div>
          <div className="d-row">
            <span>Minimum received</span>
            <b>{quoted === null ? "—" : `${trim(quoted.minimumReceive)} ${receiveCode}`}</b>
          </div>
          <div className="d-row">
            <span>Price impact</span>
            <b>{impact === null ? "—" : `${impact.toFixed(2)}%`}</b>
          </div>
          {feeRow === null ? null : (
            <div className="d-row">
              <span>Service fee ({(feeRow.feeBps / 100).toFixed(2)}%)</span>
              <b>
                {trim(feeRow.fee)} {receiveCode}
                {feeUsd === null ? "" : ` · ${feeUsd}`}
              </b>
            </div>
          )}
          <div className="d-row">
            <span>Slippage</span>
            <b>{(SLIPPAGE_BPS / 100).toFixed(2)}%</b>
          </div>
          <div className="d-row">
            <span>Network fee</span>
            <b>{fee === undefined ? "—" : `${trim(toDecimalString(fee))} XLM`}</b>
          </div>
          <div className="d-row">
            <span>Route</span>
            <b>{route ?? "—"}</b>
          </div>
        </div>

        <div className="pay-acts" style={{ marginTop: 18 }}>
          <button
            type="button"
            className={ctaClass}
            style={{ gridColumn: "1 / -1" }}
            disabled={ctaDisabled || busy}
            onClick={ctaAction}
          >
            {ctaLabel}
          </button>
        </div>

        <p className="pay-flow-note" style={{ marginTop: 14 }}>
          The quote refreshes every ten seconds. A swap is a payment to your own account in another asset, so
          the floor in the transaction is what protects you if the book moves.
        </p>
      </section>

      <SwapAssetSheet
        open={picking !== null}
        title={picking === "send" ? "You pay with" : "You receive"}
        {...(picking === "send" ? { exclude: receive } : { exclude: send })}
        held={held}
        onSelect={(asset) => {
          if (picking === "send") setSend(asset);
          else setReceive(asset);
          setRaw("");
          setError(null);
          setNote(null);
        }}
        onClose={() => setPicking(null)}
      />
    </main>
  );
}
