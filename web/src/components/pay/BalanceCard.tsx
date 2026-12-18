"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { money, signedMoney, txnAmount } from "@/lib/pay/format";
import { useNetwork } from "@/lib/network";
import { usePay } from "@/lib/pay/store";
import type { AccountKey, Txn } from "@/lib/pay/types";
import { ConnectWalletButton } from "./ConnectWalletButton";
import { ArrowUpRight, CheckIcon, ChevronDown, ReceiveIcon, TrendIcon, WalletIcon } from "./icons";
import { MoveSheet } from "./MoveSheet";
import { Sparkline } from "./Sparkline";

const label: Record<AccountKey, string> = { main: "Main", savings: "Savings" };

/**
 * Net-flow ranges, bucketed by day from the live transfer timestamps.
 * There is deliberately no fallback series: with no transfers in a range the
 * card shows an empty state instead of invented history.
 */
const RANGES = {
  "1W": { days: 7, caption: "This week" },
  "1M": { days: 30, caption: "This month" },
  All: { days: 0, caption: "All time" },
} as const;
type RangeKey = keyof typeof RANGES;
const ranges = Object.keys(RANGES) as RangeKey[];
const DAY_S = 86_400;

function flowBuckets(txns: Txn[], days: number): number[] {
  const stamped = txns.filter((t) => t.timestamp !== undefined);
  if (stamped.length === 0) return [];
  const now = Math.floor(Date.now() / 1000);
  const span =
    days > 0
      ? days
      : Math.min(90, Math.max(1, Math.floor((now - Math.min(...stamped.map((t) => t.timestamp!))) / DAY_S) + 1));
  const values = Array.from({ length: span }, () => 0);
  for (const txn of stamped) {
    const ageDays = Math.floor((now - txn.timestamp!) / DAY_S);
    const idx = span - 1 - ageDays;
    if (idx >= 0) values[idx] += txnAmount(txn);
  }
  return values;
}

function Odometer({ text }: { text: string }) {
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

export function BalanceCard() {
  const { active, setActive, balances, activeBalance, netToday, txns, live, liveLoading, connected } = usePay();
  const { net, select } = useNetwork();
  const [open, setOpen] = useState(false);
  const [moving, setMoving] = useState(false);
  const [view, setView] = useState<"account" | "flow">("account");
  const [range, setRange] = useState<RangeKey>("1W");
  const [animating, setAnimating] = useState(false);
  const [viewHeight, setViewHeight] = useState<number>();
  const wrapRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // Measure the face that is showing on every frame it changes size, so the card
  // can morph between the balance and the net flow instead of jumping.
  useLayoutEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const measure = () => setViewHeight(el.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [view, range]);

  // Clip only while the height is moving; the account menu must not be cut off.
  useEffect(() => {
    setAnimating(true);
    const id = window.setTimeout(() => setAnimating(false), 480);
    return () => window.clearTimeout(id);
  }, [view]);

  const onFlow = view === "flow";
  const empty = activeBalance === 0;
  // Connected wallet, but not reading live (wrong chain, or no token configured here).
  const wrongNetwork = connected && !live;
  const savingsUnavailable = active === "savings" && balances.savings === undefined;
  const balanceUnavailable = connected && balances.main === undefined;
  const flowValues = useMemo(
    () => (live ? flowBuckets(txns, RANGES[range].days) : []),
    [live, txns, range],
  );
  const flowTotal = flowValues.reduce((sum, value) => sum + value, 0);
  const flowCaption = RANGES[range].caption;

  return (
    <section className="pay-card" aria-label={onFlow ? "Net flow" : `${label[active]} balance`}>
      <div className="pay-bal-top">
        <div className="pay-bal-label">{onFlow ? "Net flow" : active === "main" ? "Available" : "Set aside"}</div>

        <div className="pay-bal-right">
          <Link href="/add" className="pay-ib" aria-label="Receive tUSD8">
            <ReceiveIcon size={17} />
          </Link>

          <button
            type="button"
            className="pay-ib"
            aria-label={onFlow ? "Show balance" : "Show net flow"}
            onClick={() => setView(onFlow ? "account" : "flow")}
          >
            {onFlow ? <WalletIcon size={17} /> : <TrendIcon size={17} />}
          </button>

          <div ref={wrapRef} className={`pay-pill-wrap${open ? " open" : ""}`}>
            <button
              type="button"
              className="pay-pill"
              aria-haspopup="menu"
              aria-expanded={open}
              onClick={() => setOpen((value) => !value)}
            >
              {label[active]}
              <ChevronDown size={16} />
            </button>
            <div className="pay-menu" role="menu" aria-label="Accounts">
              {(["main", "savings"] as const).map((key) => (
                <button
                  key={key}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active === key}
                  onClick={() => {
                    setActive(key);
                    setOpen(false);
                  }}
                >
                  <span className="m-name">{label[key]}</span>
                  <span className="m-bal">{balances[key] === undefined ? "—" : money(balances[key]!)}</span>
                  {active === key && (
                    <span className="m-check">
                      <CheckIcon size={15} />
                    </span>
                  )}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className={`pay-views${animating ? " anim" : ""}`} style={{ height: viewHeight }}>
        <div className="pay-view" key={view} ref={viewRef}>
          {onFlow ? (
            <>
              <div className="pay-amt">
                <Odometer text={connected && live ? signedMoney(flowTotal) : "—"} />
                <span className="tick">tUSD8</span>
                <span className="pay-sr">
                  {connected && live
                    ? `${signedMoney(flowTotal)} tUSD8 net flow, ${flowCaption.toLowerCase()}`
                    : "No net-flow data yet"}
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

              {connected && live && flowValues.length > 0 ? (
                <Sparkline key={range} values={flowValues} height={54} />
              ) : (
                <p className="pay-flow-note" style={{ marginTop: 8 }}>
                  {connected && live
                    ? "No transfers in this period yet — sent and received tUSD8 will chart here."
                    : "Connect your wallet and net flow is charted from your real transfers."}
                </p>
              )}

              <p className="pay-flow-note">Money in minus money out. tUSD8 is stable, so this is cash flow, not price.</p>
            </>
          ) : !connected ? (
            <>
              <div className="pay-amt">
                <span className="num">—</span>
                <span className="tick">tUSD8</span>
              </div>
              <p className="pay-sub" style={{ marginTop: 6 }}>
                Sign in to see your balance. Nothing here is estimated.
              </p>
            </>
          ) : wrongNetwork ? (
            <>
              <div className="pay-amt">
                <span className="num">—</span>
                <span className="tick">tUSD8</span>
              </div>
              <p className="pay-sub" style={{ marginTop: 6 }}>
                Your wallet is not on {net.label}, so no balance is loaded. Switch networks to see your tUSD8.
              </p>
            </>
          ) : savingsUnavailable || balanceUnavailable ? (
            <>
              <div className="pay-amt">
                <span className="num">—</span>
                <span className="tick">tUSD8</span>
              </div>
              <p className="pay-sub" style={{ marginTop: 6 }}>
                {liveLoading
                  ? "Loading your balance from Aevum…"
                  : savingsUnavailable
                    ? `Savings isn't configured on ${net.label} (no SessionVault address) — Main is unaffected.`
                    : "Balance still loading…"}
              </p>
            </>
          ) : (
            <>
              <div className="pay-amt">
                <Odometer text={money(activeBalance)} />
                <span className="tick">tUSD8</span>
                <span className="pay-sr">
                  {money(activeBalance)} tUSD8, {label[active]}
                </span>
              </div>

              {active === "main" ? (
                <div className={`pay-chip${netToday < 0 ? " dn" : ""}`}>
                  <b>
                    <ArrowUpRight size={13} />
                    {signedMoney(netToday)}
                  </b>
                  today
                </div>
              ) : (
                <div className="pay-chip">In SessionVault · withdraw anytime</div>
              )}
            </>
          )}
        </div>
      </div>

      <div className="pay-acts">
        {!connected ? (
          <ConnectWalletButton wide label="Sign in" />
        ) : wrongNetwork ? (
          <button type="button" className="pay-btn blue" style={{ gridColumn: "1 / -1" }} onClick={() => select(net.key)}>
            Switch to {net.label}
          </button>
        ) : savingsUnavailable && active === "savings" ? (
          <Link href="/send" className="pay-btn blue" style={{ gridColumn: "1 / -1" }}>
            Send
          </Link>
        ) : empty && active === "main" ? (
          <Link href="/add" className="pay-btn blue" style={{ gridColumn: "1 / -1" }}>
            Get test tUSD8
          </Link>
        ) : empty ? (
          <button type="button" className="pay-btn blue" style={{ gridColumn: "1 / -1" }} onClick={() => setMoving(true)}>
            Move from Main
          </button>
        ) : (
          <>
            <button
              type="button"
              className="pay-btn dark"
              disabled
              aria-label="Buy — not available yet, the Gaian on-ramp is not wired up"
            >
              Buy
            </button>
            <button
              type="button"
              className="pay-btn dark"
              disabled
              aria-label="Sell — not available yet, the Gaian off-ramp is not wired up"
            >
              Sell
            </button>
            <Link href="/send" className="pay-btn blue">
              Send
            </Link>
            <Link href="/add" className="pay-btn dark">
              Receive
            </Link>
          </>
        )}
      </div>

      <MoveSheet open={moving} onClose={() => setMoving(false)} defaultFrom={active === "main" ? "main" : "savings"} />
    </section>
  );
}
