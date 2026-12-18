"use client";

import { formatAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import type { HistoryEntry } from "@/aevum/stellar/history";
import { shortAddress } from "@/lib/pay/format";
import { ArrowDownLeft, ArrowRight, ArrowUpRight, SwapIcon } from "./icons";

/** The one row shape for on-chain payments: who, what, how much, when. */
export function HistoryRow({ entry, self }: { entry: HistoryEntry; self?: string | null }) {
  const net = networkConfig(useStellarNetwork());
  const incoming = entry.direction === "in";
  const peer = entry.counterparty === null ? null : shortAddress(entry.counterparty);
  const toSelf = self != null && entry.counterparty === self;
  const code = entry.asset?.code ?? "XLM";

  const swap = entry.swap && entry.path !== null ? entry.path : null;
  const sentCode = swap?.sent.asset?.code ?? "XLM";
  const receivedCode = swap?.received.asset?.code ?? code;

  const title =
    swap !== null
      ? `Swapped ${sentCode} → ${receivedCode}`
      : entry.kind === "create_account"
        ? incoming
          ? "Account created"
          : `Created ${peer ?? "an account"}`
        : entry.kind === "account_merge"
          ? incoming
            ? "Merged in"
            : `Merged into ${peer ?? "another account"}`
          : toSelf
            ? incoming
              ? "From yourself"
              : "To yourself"
            : peer === null
              ? entry.kind === "other"
                ? "Other operation"
                : incoming
                  ? "Received"
                  : "Sent"
              : incoming
                ? `From ${peer}`
                : `To ${peer}`;

  // A swap has no direction to report: one asset left and another arrived, and
  // the amount column shows the leg that landed.
  const note =
    swap !== null
      ? swap.sent.amount === null
        ? `Swapped ${sentCode} for ${receivedCode}`
        : `Sent ${formatAmount(swap.sent.amount)} ${sentCode}`
      : entry.path !== null && !incoming && entry.path.sent.amount !== null
        ? `Sent ${formatAmount(entry.path.sent.amount)} ${sentCode} · they got ${code}`
        : incoming
          ? `Received ${code}`
          : `Sent ${code}`;

  const explorer = `https://stellar.expert/explorer/${net.key === "mainnet" ? "public" : "testnet"}/tx/${entry.txHash}`;
  const time = new Date(entry.createdAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

  return (
    <div className="pay-row">
      <span className="pay-av icon" aria-hidden="true">
        {swap !== null ? (
          <SwapIcon size={18} />
        ) : incoming ? (
          <ArrowDownLeft size={18} />
        ) : entry.kind === "other" ? (
          <ArrowRight size={18} />
        ) : (
          <ArrowUpRight size={18} />
        )}
      </span>
      <div className="pay-row-main">
        <div className="pay-row-title">{title}</div>
        <div className="pay-row-note">{note}</div>
      </div>
      <div className="pay-row-amt">
        <span className={`a${incoming || swap !== null ? " in" : ""}`}>
          {swap !== null
            ? swap.received.amount === null
              ? `+${receivedCode}`
              : `+${formatAmount(swap.received.amount)} ${receivedCode}`
            : entry.amount === null
              ? "—"
              : `${incoming ? "+" : "−"}${formatAmount(entry.amount)} ${code}`}
        </span>
        {entry.txHash === "" ? (
          <span className="st">{time}</span>
        ) : (
          <a className="st" href={explorer} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
            {time} ↗
          </a>
        )}
      </div>
    </div>
  );
}

const MS_PER_DAY = 86_400_000;

/** Local-calendar day label, so a payment at 00:05 lands on the day it happened. */
export function dayLabel(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "Undated";

  const startOf = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((startOf(new Date()) - startOf(at)) / MS_PER_DAY);

  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return at.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Entries arrive newest first, so equal labels stay contiguous. */
export function groupByDay(entries: HistoryEntry[]): { day: string; items: HistoryEntry[] }[] {
  const groups: { day: string; items: HistoryEntry[] }[] = [];
  for (const entry of entries) {
    const day = dayLabel(entry.createdAt);
    const last = groups[groups.length - 1];
    if (last !== undefined && last.day === day) last.items.push(entry);
    else groups.push({ day, items: [entry] });
  }
  return groups;
}
