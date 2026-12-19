"use client";

import { useEffect, useMemo, useState } from "react";
import { useAccount } from "wagmi";
import { explain } from "@/lib/errors";
import { money } from "@/lib/pay/format";
import { useNetwork } from "@/lib/network";
import { usePay } from "@/lib/pay/store";
import type { AccountKey } from "@/lib/pay/types";
import { CheckIcon, SwapIcon } from "./icons";
import { ConnectWalletButton } from "./ConnectWalletButton";
import { Sheet } from "./Sheet";
import { SlideToConfirm } from "./SlideToConfirm";

const label: Record<AccountKey, string> = { main: "Main", savings: "Savings" };

export function MoveSheet({
  open,
  onClose,
  defaultFrom = "main",
}: {
  open: boolean;
  onClose: () => void;
  defaultFrom?: AccountKey;
}) {
  const { balances, move, connected } = usePay();
  const { net } = useNetwork();
  const { chainId } = useAccount();
  const [from, setFrom] = useState<AccountKey>(defaultFrom);
  const [raw, setRaw] = useState("");
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFrom(defaultFrom);
    setRaw("");
    setDone(null);
    setError(null);
  }, [open, defaultFrom]);

  const to: AccountKey = from === "main" ? "savings" : "main";
  const available = from === "main" ? balances.main : balances.savings;
  const amount = Number.parseFloat(raw.replace(/,/g, ""));
  const valid =
    available !== undefined && Number.isFinite(amount) && amount > 0 && amount <= available;
  const wrongNetwork = connected && chainId !== net.chain.id;
  const savingsConfigured = Boolean(net.vault);

  const quick = useMemo(() => {
    const base = available ?? 0;
    const values = [25, 50, 100].filter((v) => v < base);
    return base > 0 ? [...values, base] : values;
  }, [available]);

  const setAmount = (value: number) => setRaw(String(Number(value.toFixed(2))));

  const title = !connected
    ? "Connect wallet to move money"
    : wrongNetwork
      ? "Switch network to move money"
      : !savingsConfigured
        ? "Savings is not configured here"
        : done === null
          ? `Move to ${label[to].toLowerCase()}`
          : "Moved";

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      sub={done === null && connected && !wrongNetwork && savingsConfigured ? "On-chain via SessionVault: deposit to set aside, withdraw back to Main." : undefined}
    >
      {!connected ? (
        <>
          <p className="pay-sub" style={{ marginBottom: 18 }}>
            Savings is your real SessionVault balance. Connect a wallet on {net.label} to see it and move money
            between Main and Savings — there is no demo balance to move.
          </p>
          <ConnectWalletButton wide onPress={onClose} />
        </>
      ) : wrongNetwork ? (
        <>
          <p className="pay-sub" style={{ marginBottom: 18 }}>
            Your wallet is on another network. Switch to {net.label} ({net.chain.id}) to move money.
          </p>
          <button type="button" className="pay-btn blue wide" onClick={onClose}>
            Done
          </button>
        </>
      ) : !savingsConfigured ? (
        <>
          <p className="pay-sub" style={{ marginBottom: 18 }}>
            No SessionVault is configured on {net.label}. Set{" "}
            <span className="pay-kbd">NEXT_PUBLIC_VAULT_{net.key.toUpperCase()}</span> in{" "}
            <span className="pay-kbd">web/.env.local</span> to your deployed SessionVault, then Savings moves
            settle on-chain.
          </p>
          <button type="button" className="pay-btn blue wide" onClick={onClose}>
            Done
          </button>
        </>
      ) : done === null ? (
        available === undefined ? (
          <p className="pay-sub" aria-live="polite">
            Loading your {label[from]} balance from {net.label}…
          </p>
        ) : (
          <>
            <div className="pay-move-acc">
              <div className="pay-acc-line">
                <div>
                  <div className="n">From</div>
                  <div className="v">{label[from]}</div>
                </div>
                <div className="v num">{money(balances[from] ?? 0)}</div>
              </div>
              <button
                type="button"
                className="pay-swap"
                aria-label={`Swap direction: move from ${label[to]} instead`}
                onClick={() => {
                  setFrom(to);
                  setRaw("");
                  setError(null);
                }}
              >
                <SwapIcon size={16} />
              </button>
              <div className="pay-acc-line">
                <div>
                  <div className="n">To</div>
                  <div className="v">{label[to]}</div>
                </div>
                <div className="v num">{money(balances[to] ?? 0)}</div>
              </div>
            </div>

            <div className="pay-entry" style={{ marginTop: 22 }}>
              <span className="sym">tUSD8</span>
              <input
                inputMode="decimal"
                value={raw}
                onChange={(event) => setRaw(event.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="0.00"
                aria-label={`Amount to move to ${label[to]}`}
              />
            </div>
            <div className={`pay-hint${raw && !valid ? " bad" : ""}`}>
              {raw && !valid ? "That is more than this account holds." : `Available ${money(available)}`}
            </div>

            <div className="pay-quick">
              {quick.map((value, index) => (
                <button key={`${value}-${index}`} type="button" onClick={() => setAmount(value)}>
                  {index === quick.length - 1 && value === available ? "Max" : money(value, 0, 0)}
                </button>
              ))}
            </div>

            <SlideToConfirm
              key={`${from}-${raw}`}
              label={`Slide to move to ${label[to]}`}
              releaseLabel="Release to move"
              doneLabel="Moved"
              disabled={!valid}
              onConfirm={async () => {
                setError(null);
                try {
                  await move(from, to, amount);
                  setDone(amount);
                } catch (err) {
                  setError(explain(err));
                  throw err;
                }
              }}
            />
            {error && (
              <p style={{ marginTop: 10, textAlign: "center", fontSize: 12.5, color: "var(--pay-down)" }} role="alert">
                {error}
              </p>
            )}
          </>
        )
      ) : (
        <div className="pay-receipt">
          <div className="pay-ring">
            <span className="ok">
              <CheckIcon size={26} />
            </span>
          </div>
          <h1>Moved</h1>
          <div className="big num">{money(done)}</div>
          <p className="meta">
            {label[from]} → {label[to]}
            <br />
            Confirmed on {net.label}
          </p>
          <div className="acts">
            <button type="button" className="pay-btn blue wide" onClick={onClose}>
              Done
            </button>
            <button
              type="button"
              className="pay-btn ghost wide"
              onClick={() => {
                setDone(null);
                setFrom(to);
                setRaw("");
                setError(null);
              }}
            >
              Move it back
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
