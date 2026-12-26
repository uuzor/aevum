"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount, usePaymentHistory } from "@/aevum/queries/useChain";
import type { AssetRef } from "@/aevum/stellar/account";
import type { HistoryEntry } from "@/aevum/stellar/history";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { ReceiveIcon, TrendIcon, WalletIcon } from "./icons";
import { SendSheet } from "./SendSheet";
import { Sparkline } from "./Sparkline";

const DAY_S = 86_400;

/** Ranges are bucketed by day from the payment timestamps; no series, no chart. */
const RANGES = {
  "1W": { days: 7, caption: "This week" },
  "1M": { days: 30, caption: "This month" },
  All: { days: 0, caption: "All time" },
} as const;
type RangeKey = keyof typeof RANGES;
const ranges = Object.keys(RANGES) as RangeKey[];

interface Flow {
  entry: HistoryEntry;
  delta: bigint;
}

/**
 * What one entry did to this account's dollar balance.
 *
 * A swap moves two assets at once, so the entry's own amount is only half the
 * story: a sale of USDC for XLM reports the XLM it landed, and reading that as
 * the amount would drop the dollars that left. Each leg counts only when it is
 * the dollar asset, and only the sent leg counts when we are the sender.
 */
function usdcFlow(entry: HistoryEntry, dollar: AssetRef): bigint {
  const isDollar = (asset: AssetRef | null) =>
    asset !== null && asset.code === dollar.code && asset.issuer === dollar.issuer;

  if (entry.path !== null) {
    let delta = 0n;
    if (entry.direction === "out" && isDollar(entry.path.sent.asset)) delta -= entry.path.sent.amount ?? 0n;
    if (isDollar(entry.path.received.asset)) delta += entry.path.received.amount ?? 0n;
    return delta;
  }

  if (!isDollar(entry.asset) || entry.amount === null) return 0n;
  return entry.direction === "in" ? entry.amount : -entry.amount;
}

function flowBuckets(entries: Flow[], days: number): number[] {
  const stamped = entries
    .map((entry) => ({
      at: Math.floor(new Date(entry.entry.createdAt).getTime() / 1000),
      value: Number(entry.delta) / 1e7,
    }))
    .filter((entry) => Number.isFinite(entry.at));
  if (stamped.length === 0) return [];

  const now = Math.floor(Date.now() / 1000);
  const oldest = Math.min(...stamped.map((entry) => entry.at));
  const span = days > 0 ? days : Math.min(90, Math.max(1, Math.floor((now - oldest) / DAY_S) + 1));
  const values = Array.from({ length: span }, () => 0);
  for (const entry of stamped) {
    const index = span - 1 - Math.floor((now - entry.at) / DAY_S);
    if (index >= 0 && index < span) values[index] += entry.value;
  }
  return values;
}

function Odometer({ text }: { text: string }) {
  // An em dash at 44px and weight 500 reads as a redaction bar, not as "no
  // value yet", so the placeholder is set small and quiet instead.
  if (text === "—") return <span className="pay-amt-none">—</span>;
  return (
    <span className="digits" aria-hidden="true">
      {Array.from(text).map((char, index) => (
        <span className="pay-digit" key={`${index}-${char}`}>
          {char}
        </span>
      ))}
    </span>
  );
}

type CardState = "signed-out" | "loading" | "error" | "unfunded" | "no-usdc" | "ready";

/**
 * The balance is the connected Stellar account's USDC, read from Horizon, and the
 * other face is its net flow from the same payments the activity feed lists.
 * Every state below is a real one — signed out, still reading, unreadable,
 * unfunded, no trustline — and none of them is filled in with a number.
 */
export function BalanceCard() {
  const { address, isAuthenticated } = useCavosAdapter();
  const net = networkConfig(useStellarNetwork());
  const account = useAccount(isAuthenticated ? address : null);
  const history = usePaymentHistory(isAuthenticated ? address : null);
  const [sending, setSending] = useState(false);
  const [view, setView] = useState<"account" | "flow">("account");
  const [range, setRange] = useState<RangeKey>("1W");
  const [animating, setAnimating] = useState(false);
  const [viewHeight, setViewHeight] = useState<number>();
  const viewRef = useRef<HTMLDivElement>(null);

  // Measure the face that is showing on every frame it changes size, so the card
  // morphs between the balance and the net flow instead of jumping.
  useLayoutEffect(() => {
    const element = viewRef.current;
    if (element === null) return;
    const measure = () => setViewHeight(element.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [view, range, account.isPending, history.isPending]);

  // Clip only while the height is moving; the send sheet must not be cut off.
  useEffect(() => {
    setAnimating(true);
    const id = window.setTimeout(() => setAnimating(false), 480);
    return () => window.clearTimeout(id);
  }, [view]);

  const usdc = account.data?.balances.find(
    (entry) => entry.asset !== null && entry.asset.code === net.usdc.code && entry.asset.issuer === net.usdc.issuer,
  );

  const state: CardState = !isAuthenticated
    ? "signed-out"
    : account.isPending
      ? "loading"
      : account.isError
        ? "error"
        : account.data?.exists === false
          ? "unfunded"
          : usdc === undefined
            ? "no-usdc"
            : "ready";

  const copy: Record<CardState, string | null> = {
    "signed-out": "Sign in to see your balance. Nothing here is estimated.",
    loading: `Reading your ${net.usdc.code} balance from Stellar…`,
    error: "Couldn't read this account from Horizon. That is a network problem, not an empty wallet.",
    unfunded: "This account isn't on the ledger yet. Receive USDC to activate it.",
    "no-usdc": `No ${net.usdc.code} trustline on this account yet, so it holds none.`,
    ready: null,
  };

  const flows = useMemo<Flow[]>(() => {
    const dollar: AssetRef = { code: net.usdc.code, issuer: net.usdc.issuer };
    const pages = history.data?.pages ?? [];
    return pages
      .flatMap((page) => page.entries)
      .map((entry) => ({ entry, delta: usdcFlow(entry, dollar) }))
      .filter((flow) => flow.delta !== 0n);
  }, [history.data, net.usdc.code, net.usdc.issuer]);

  const flowTotal = flows.reduce((sum, flow) => sum + flow.delta, 0n);
  const flowValues = useMemo(() => flowBuckets(flows, RANGES[range].days), [flows, range]);
  const flowCaption = RANGES[range].caption;
  const onFlow = view === "flow";
  const readingFlow = history.isPending || account.isPending;

  return (
    <section className="pay-card" aria-label={onFlow ? "Net flow" : `${net.usdc.code} balance`}>
      <div className="pay-bal-top">
        <div className="pay-bal-label">{onFlow ? "Net flow" : "Balance"}</div>

        <div className="pay-bal-right">
          <Link href="/receive" className="pay-ib" aria-label={`Receive ${net.usdc.code}`}>
            <ReceiveIcon size={17} />
          </Link>

          <button
            type="button"
            className="pay-ib"
            aria-label={onFlow ? "Show balance" : "Show net flow"}
            aria-pressed={onFlow}
            onClick={() => setView(onFlow ? "account" : "flow")}
          >
            {onFlow ? <WalletIcon size={17} /> : <TrendIcon size={17} />}
          </button>
        </div>
      </div>

      <div className={`pay-views${animating ? " anim" : ""}`} style={{ height: viewHeight }}>
        <div className="pay-view" key={view} ref={viewRef}>
          {onFlow ? (
            <>
              <div className="pay-amt">
                <Odometer text={state === "signed-out" || readingFlow ? "—" : `${flowTotal > 0n ? "+" : ""}${formatAmount(flowTotal)}`} />
                <span className="tick">{net.usdc.code}</span>
                <span className="pay-sr">
                  {state === "signed-out" || readingFlow
                    ? "No net-flow data yet"
                    : `${formatAmount(flowTotal)} ${net.usdc.code} net flow, ${flowCaption.toLowerCase()}`}
                </span>
              </div>

              <div className="pay-flow-row">
                <div className="pay-ranges" role="group" aria-label="Range">
                  {ranges.map((key) => (
                    <button key={key} type="button" aria-pressed={range === key} onClick={() => setRange(key)}>
                      {key}
                    </button>
                  ))}
                </div>
                <span className="pay-flow-cap">{flowCaption}</span>
              </div>

              {state === "signed-out" ? (
                <p className="pay-flow-note" style={{ marginTop: 8 }}>
                  Sign in and net flow is charted from your real transfers.
                </p>
              ) : readingFlow ? (
                <p className="pay-flow-note" style={{ marginTop: 8 }} aria-live="polite">
                  Reading your payments from Stellar…
                </p>
              ) : flowValues.length > 0 ? (
                <Sparkline key={range} values={flowValues} height={54} />
              ) : (
                <p className="pay-flow-note" style={{ marginTop: 8 }}>
                  No transfers in this period yet — sent and received {net.usdc.code} will chart here.
                </p>
              )}

              <p className="pay-flow-note">
                Money in minus money out. {net.usdc.code} is stable, so this is cash flow, not price.
              </p>
            </>
          ) : (
            <>
              <div className="pay-amt">
                <Odometer text={state === "ready" && usdc !== undefined ? formatAmount(usdc.balance) : "—"} />
                <span className="tick">{net.usdc.code}</span>
                <span className="pay-sr">
                  {state === "ready" && usdc !== undefined
                    ? `${formatAmount(usdc.balance)} ${net.usdc.code} on ${net.label}`
                    : "No balance loaded"}
                </span>
              </div>

              {copy[state] !== null && (
                <p className="pay-sub" style={{ marginTop: 6 }} aria-live="polite">
                  {copy[state]}
                </p>
              )}
            </>
          )}
        </div>
      </div>

      {/* Signed out there is nothing to act on, so the row is not rendered at
          all: an empty grid still holds its gap and leaves a hole under the
          placeholder balance. */}
      {state === "signed-out" ? null : (
      <div className="pay-acts">
        {state === "error" ? (
          <button
            type="button"
            className="pay-btn blue"
            style={{ gridColumn: "1 / -1" }}
            onClick={() => void account.refetch()}
          >
            Try again
          </button>
        ) : (
          <>
            <button type="button" className="pay-btn blue" onClick={() => setSending(true)}>
              Send
            </button>
            <Link href="/receive" className="pay-btn dark">
              Receive
            </Link>
          </>
        )}
      </div>
      )}

      <SendSheet open={sending} onClose={() => setSending(false)} />
    </section>
  );
}
