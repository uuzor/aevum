import type { TxKind, Txn } from "./types";

/** `1,284.50` — English grouping, always tabular when rendered. */
export function money(value: number, minimum = 2, maximum = 2) {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: minimum,
    maximumFractionDigits: maximum,
  });
}

/** `+13.50` / `−86.50` — a true minus sign, not a hyphen. */
export function signedMoney(value: number) {
  return `${value >= 0 ? "+" : "−"}${money(Math.abs(value))}`;
}

export function shortAddress(address: string) {
  return address.length > 13 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

export function isIncoming(kind: TxKind) {
  return kind === "receive" || kind === "deposit" || kind === "move-in";
}

/** Positive for money in, negative for money out. */
export function txnAmount(txn: Txn) {
  return isIncoming(txn.kind) ? txn.amount : -txn.amount;
}

export function txnTitle(txn: Txn) {
  if (txn.kind === "deposit") return "Deposit";
  if (txn.kind === "move-in") return "From Main";
  if (txn.kind === "move-out") return "To Savings";
  return "Transfer";
}
