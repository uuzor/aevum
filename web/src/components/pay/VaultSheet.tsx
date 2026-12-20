"use client";

/**
 * Deposit into the vault, or take money back out.
 *
 * Amounts are entered in XLM because that is what a person holds; shares are an
 * implementation detail of the contract and are only shown as a footnote. A
 * withdrawal converts at the current price per share, so a full exit asks for
 * every share rather than for a number that might round one stroop short.
 */
import { useEffect, useMemo, useState } from "react";
import { formatAmount, parseAmount } from "@/aevum/money";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { useAccount } from "@/aevum/queries/useChain";
import { useDepositToVault, useWithdrawFromVault, type VaultView } from "@/aevum/queries/useVault";
import { nativeReserve } from "@/aevum/stellar/account";
import { assetsToShares, sharesToAssets } from "@/aevum/stellar/vault";
import { WalletError } from "@/aevum/stellar/wallet";
import { useCavosAdapter } from "@/aevum/wallet/useCavosAdapter";
import { Sheet } from "./Sheet";

export type VaultMode = "deposit" | "withdraw";

/** Keeps enough XLM behind for the reserve and the contract call's fee. */
const FEE_BUFFER = 100_000n;

const AMOUNT_SHAPE = /^\d*\.?\d{0,7}$/;

export function VaultSheet({
  open,
  onClose,
  mode,
  vault,
  tokenCode,
}: {
  open: boolean;
  onClose: () => void;
  mode: VaultMode;
  vault: VaultView | undefined;
  tokenCode: string;
}) {
  const net = networkConfig(useStellarNetwork());
  const { adapter, address } = useCavosAdapter();
  const account = useAccount(address);
  const deposit = useDepositToVault({ wallet: adapter, address });
  const withdraw = useWithdrawFromVault({ wallet: adapter, address });

  const [raw, setRaw] = useState("");
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRaw("");
    setAll(false);
    setError(null);
    setDone(null);
  }, [open, mode]);

  const price = vault?.pricePerShare ?? 0n;
  const position = vault?.position ?? null;
  const holding = account.data;

  const spendableXlm = useMemo(() => {
    if (holding === undefined) return undefined;
    const free = holding.xlm - nativeReserve(holding.subentryCount) - FEE_BUFFER;
    return free > 0n ? free : 0n;
  }, [holding]);

  const available = mode === "deposit" ? spendableXlm : (position?.assets ?? undefined);

  let amount: bigint | null = null;
  try {
    amount = raw.trim() === "" ? null : parseAmount(raw);
  } catch {
    amount = null;
  }

  // Withdrawing asks for shares; the contract has no "withdraw this much" call,
  // so the XLM the user typed is converted at the price the vault reports now.
  const shares =
    mode === "withdraw" && all
      ? (position?.shares ?? 0n)
      : mode === "withdraw" && amount !== null
        ? assetsToShares(amount, price === 0n ? 10n ** 12n : price)
        : 0n;

  const tooMuch = amount !== null && available !== undefined && amount > available;
  const nothing = mode === "withdraw" ? shares <= 0n : (amount ?? 0n) <= 0n;
  const pending = deposit.isPending || withdraw.isPending;
  const ready = !pending && !tooMuch && !nothing && amount !== null;

  const submit = async () => {
    setError(null);
    try {
      if (mode === "deposit") {
        if (amount === null) return;
        const result = await deposit.mutateAsync(amount);
        setDone(`${formatAmount(amount)} ${tokenCode} deposited — ${result.shares.toLocaleString("en-US")} shares minted.`);
        return;
      }
      if (shares <= 0n) return;
      const result = await withdraw.mutateAsync(shares);
      setDone(`${formatAmount(result.assets)} ${tokenCode} is back in your wallet.`);
    } catch (cause) {
      setError(
        cause instanceof WalletError && cause.code === "REJECTED"
          ? "You cancelled the signature. Nothing moved."
          : cause instanceof Error
            ? cause.message
            : "the transaction failed",
      );
    }
  };

  const title = mode === "deposit" ? "Put money to work" : "Take it back out";

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      sub={
        vault === undefined
          ? undefined
          : `Vault on Stellar ${net.label} · ${formatAmount(vault.totalAssets)} ${tokenCode} supplied by everyone`
      }
    >
      {done !== null ? (
        <>
          <p className="pay-sub" style={{ marginBottom: 18 }}>
            {done}
          </p>
          <button type="button" className="pay-btn blue wide" onClick={onClose}>
            Done
          </button>
        </>
      ) : (
        <>
          <div className="pay-entry">
            <span className="sym">{tokenCode}</span>
            <input
              inputMode="decimal"
              value={raw}
              onChange={(event) => {
                const next = event.target.value.replace(/,/g, "").replace(/[^0-9.]/g, "");
                if (AMOUNT_SHAPE.test(next)) {
                  setRaw(next);
                  setAll(false);
                }
              }}
              placeholder="0.00"
              autoFocus
              aria-label={`Amount in ${tokenCode}`}
            />
          </div>

          <div className={`pay-hint${tooMuch ? " bad" : ""}`}>
            {available === undefined
              ? "Reading your balance…"
              : tooMuch
                ? mode === "deposit"
                  ? "That is more than your wallet can put in and still pay the fee."
                  : "That is more than your vault position."
                : mode === "deposit"
                  ? `Available ${formatAmount(available)} ${tokenCode} after the reserve`
                  : `In the vault ${formatAmount(available)} ${tokenCode}`}
          </div>

          <div className="pay-quick">
            {[25, 50, 100]
              .filter((value) => available !== undefined && BigInt(value) * 10_000_000n <= available)
              .map((value) => (
                <button key={value} type="button" onClick={() => setRaw(String(value))}>
                  {value}
                </button>
              ))}
            <button
              type="button"
              disabled={available === undefined || available === 0n}
              onClick={() => {
                if (available === undefined) return;
                setRaw(formatAmount(available, 7).replace(/,/g, ""));
                setAll(true);
              }}
            >
              Max
            </button>
          </div>

          {mode === "withdraw" && shares > 0n && price > 0n && (
            <p className="pay-flow-note" style={{ marginTop: 10 }}>
              Burns {shares.toLocaleString("en-US")} shares at {formatAmount(price / 10n ** 6n, 6)} {tokenCode} each.
            </p>
          )}

          <div className="pay-acts">
            <button
              type="button"
              className="pay-btn blue"
              style={{ gridColumn: "1 / -1" }}
              disabled={!ready}
              onClick={() => void submit()}
            >
              {pending
                ? "Waiting for your signature…"
                : mode === "deposit"
                  ? "Deposit"
                  : "Withdraw"}
            </button>
          </div>

          {error !== null && (
            <p className="pay-sub" style={{ marginTop: 12, color: "var(--pay-down)" }} role="alert">
              {error}
            </p>
          )}

          <p className="pay-flow-note" style={{ marginTop: 14 }}>
            {mode === "deposit"
              ? "The vault lends this out to the venues below and your share of it grows with the interest they pay. The rate can fall to zero, and the contract is not insured."
              : "Withdrawals are paid from the vault's idle balance first, then unwound from venues. If a venue cannot return the money, the transaction fails and your shares stay put."}
          </p>
        </>
      )}
    </Sheet>
  );
}
