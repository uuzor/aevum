"use client";

/**
 * The policy, in the owner's hands.
 *
 * These are our own limits, not the custodian's ceiling. Raising them past the
 * ceiling is a different thing entirely: the ceiling lives at the vendor and a
 * change to it has to be approved there, so this sheet says so instead of
 * pretending a save is enough.
 */
import { useState } from "react";

import { ApiError } from "@/aevum/api";
import type { AccountView } from "@/aevum/api/types";
import { useUpdateLimits } from "@/aevum/queries/useAccounts";
import { Sheet } from "./Sheet";

interface Props {
  open: boolean;
  onClose: () => void;
  account: AccountView;
}

const CEILING_HEADROOM = 1.25;

/** The assets a household can allow. The server refuses anything unpriced. */
const KNOWN_ASSETS = ["USDC", "XLM"];

export function FamilyLimitsSheet({ open, onClose, account }: Props) {
  const save = useUpdateLimits(account.id);

  const [perTx, setPerTx] = useState(String(account.limits.perTransactionUsd));
  const [daily, setDaily] = useState(String(account.limits.dailyUsd));
  const [hourly, setHourly] = useState(String(account.limits.hourlyCount));
  const [assets, setAssets] = useState<string[]>(account.limits.assets);
  const [error, setError] = useState<string | null>(null);

  const perTxNumber = Number(perTx);
  const dailyNumber = Number(daily);
  const valid =
    Number.isFinite(perTxNumber) &&
    Number.isFinite(dailyNumber) &&
    Number.isInteger(Number(hourly)) &&
    Number(hourly) > 0 &&
    perTxNumber > 0 &&
    dailyNumber > 0 &&
    perTxNumber <= dailyNumber &&
    assets.length > 0;

  const toggle = (symbol: string) =>
    setAssets((current) =>
      current.includes(symbol) ? current.filter((item) => item !== symbol) : [...current, symbol],
    );

  const submit = async () => {
    setError(null);
    try {
      await save.mutateAsync({
        perTransactionUsd: perTxNumber,
        dailyUsd: dailyNumber,
        hourlyCount: Number(hourly),
        assets,
      });
      onClose();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Something went wrong");
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Limits"
      sub="What a member may spend without asking. The custodian's ceiling sits above this and is not changed here."
    >
      <div className="fam-pair">
        <label className="pay-field">
          <span className="pay-eyebrow">Per payout (USD)</span>
          <input
            className="pay-input"
            inputMode="decimal"
            value={perTx}
            onChange={(e) => setPerTx(e.target.value)}
          />
        </label>
        <label className="pay-field">
          <span className="pay-eyebrow">Per day (USD)</span>
          <input
            className="pay-input"
            inputMode="decimal"
            value={daily}
            onChange={(e) => setDaily(e.target.value)}
          />
        </label>
      </div>

      <label className="pay-field">
        <span className="pay-eyebrow">Payouts per hour</span>
        <input
          className="pay-input"
          inputMode="numeric"
          value={hourly}
          onChange={(e) => setHourly(e.target.value)}
        />
      </label>

      <div className="pay-field">
        <span className="pay-eyebrow">Allowed assets</span>
        <div className="fam-assets">
          {KNOWN_ASSETS.map((symbol) => (
            <button
              key={symbol}
              type="button"
              className={`fam-asset ${assets.includes(symbol) ? "on" : ""}`}
              aria-pressed={assets.includes(symbol)}
              onClick={() => toggle(symbol)}
            >
              {symbol}
            </button>
          ))}
        </div>
      </div>

      {valid && (
        <p className="pay-sub" style={{ marginTop: 4 }}>
          The custodian's hard ceiling becomes {Math.round(perTxNumber * CEILING_HEADROOM * 100) / 100} USD per
          payout and {Math.round(dailyNumber * CEILING_HEADROOM * 100) / 100} USD per day. A ceiling change is
          approved by the vendor, so it may sit as pending for a moment.
        </p>
      )}

      {!valid && (
        <p className="fam-error">
          Every limit must be positive, the per-payout limit cannot exceed the daily one, and at least one asset
          must be allowed.
        </p>
      )}

      {error !== null && <p className="fam-error">{error}</p>}

      <button
        type="button"
        className="pay-btn blue"
        style={{ width: "100%", marginTop: 18 }}
        disabled={!valid || save.isPending}
        onClick={() => void submit()}
      >
        {save.isPending ? "Saving…" : "Save limits"}
      </button>
    </Sheet>
  );
}
