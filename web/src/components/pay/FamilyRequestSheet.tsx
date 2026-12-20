"use client";

/**
 * Asking the family wallet for money.
 *
 * The screen asks the server what the amount would do before it submits, so the
 * child is told "this needs your dad" while they can still change their mind,
 * rather than after the money has already been judged. One call submits either
 * way: the server decides whether it pays or waits.
 */
import { useEffect, useRef, useState } from "react";

import { ApiError } from "@/aevum/api";
import type { AccountView, PayoutPreview } from "@/aevum/api/types";
import { shortAddress } from "@/aevum/format";
import { usePreviewPayout, useRequestPayout } from "@/aevum/queries/useAccounts";
import { CheckIcon, InfoIcon } from "./icons";
import { Sheet } from "./Sheet";

interface Props {
  open: boolean;
  onClose: () => void;
  account: AccountView;
}

const STELLAR_ADDRESS = /^G[A-Z2-7]{55}$/;

/** Cheap, and enough to stop a typo reaching the vendor. */
function looksLikeAddress(value: string): boolean {
  return STELLAR_ADDRESS.test(value.trim());
}

export function FamilyRequestSheet({ open, onClose, account }: Props) {
  const wallets = account.wallets.filter((wallet) => wallet.status === "ready");
  const assets = account.limits.assets;

  const [walletId, setWalletId] = useState(wallets[0]?.walletId ?? "");
  const [asset, setAsset] = useState(assets[0] ?? "USDC");
  const [amount, setAmount] = useState("");
  const [recipient, setRecipient] = useState("");
  const [memo, setMemo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PayoutPreview | null>(null);
  const [done, setDone] = useState<{ kind: "paid" | "waiting"; detail: string } | null>(null);

  const askPreview = usePreviewPayout(account.id);
  const send = useRequestPayout(account.id);
  // Typing fast fires overlapping previews; only the newest answer may land.
  const previewSeq = useRef(0);

  // The preview is the point of this sheet, so it follows the amount as it is
  // typed. Debounced because every keystroke would otherwise be a request.
  useEffect(() => {
    if (!open) return;
    const value = amount.trim();
    if (value === "" || Number(value) <= 0) {
      setPreview(null);
      return;
    }
    const seq = previewSeq.current + 1;
    previewSeq.current = seq;
    const timer = setTimeout(() => {
      askPreview
        .mutateAsync({ assetId: asset, amount: value })
        .then((answer) => {
          if (previewSeq.current === seq) setPreview(answer);
        })
        .catch(() => {
          if (previewSeq.current === seq) setPreview(null);
        });
    }, 350);
    return () => clearTimeout(timer);
    // askPreview is a stable mutation object; the inputs are what matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, asset, amount]);

  const reset = () => {
    setAmount("");
    setRecipient("");
    setMemo("");
    setError(null);
    setPreview(null);
    setDone(null);
  };

  const close = () => {
    reset();
    onClose();
  };

  const submit = async () => {
    setError(null);
    if (walletId === "") return setError("This account has no wallet yet.");
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed <= 0) return setError("Enter an amount.");
    if (!looksLikeAddress(recipient)) return setError("That does not look like a Stellar address.");

    try {
      const result = await send.mutateAsync({
        walletId,
        assetId: asset,
        amount: amount.trim(),
        recipientAddress: recipient.trim(),
        ...(memo.trim() === "" ? {} : { memo: memo.trim() }),
      });

      setDone(
        result.outcome === "executed"
          ? {
              kind: "paid",
              detail: `Sent to ${shortAddress(recipient.trim())}. The money has left the wallet.`,
            }
          : {
              kind: "waiting",
              detail:
                result.request.reason ??
                "This is above the limit, so the owner has to approve it.",
            },
      );
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Something went wrong");
    }
  };

  if (done !== null) {
    return (
      <Sheet open={open} onClose={close} title={done.kind === "paid" ? "Sent" : "Waiting for approval"}>
        <div className="fam-done">
          <span className={`fam-done-mark ${done.kind}`} aria-hidden="true">
            {done.kind === "paid" ? <CheckIcon size={22} /> : <InfoIcon size={22} />}
          </span>
          <p className="pay-sub" style={{ marginTop: 12 }}>
            {done.detail}
          </p>
          {done.kind === "waiting" && (
            <p className="pay-sub" style={{ marginTop: 8 }}>
              Nothing has left the wallet. Someone who can approve has to say yes before it pays.
            </p>
          )}
        </div>
        <button type="button" className="pay-btn blue" style={{ width: "100%", marginTop: 20 }} onClick={close}>
          Done
        </button>
      </Sheet>
    );
  }

  return (
    <Sheet
      open={open}
      onClose={close}
      title="Send from the family wallet"
      sub="Under the limit it pays straight away. Above it, the owner approves first."
    >
      {wallets.length === 0 ? (
        <p className="pay-sub">
          This account has no wallet yet. Ask the owner to create one from the family page.
        </p>
      ) : (
        <>
          {wallets.length > 1 && (
            <div className="pay-field">
              <span className="pay-eyebrow">From</span>
              <select className="pay-input" value={walletId} onChange={(e) => setWalletId(e.target.value)}>
                {wallets.map((wallet) => (
                  <option key={wallet.walletId} value={wallet.walletId}>
                    {wallet.label ?? shortAddress(wallet.address ?? wallet.walletId)}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="fam-assets" role="group" aria-label="Asset">
            {assets.map((symbol) => (
              <button
                key={symbol}
                type="button"
                className={`fam-asset ${asset === symbol ? "on" : ""}`}
                aria-pressed={asset === symbol}
                onClick={() => setAsset(symbol)}
              >
                {symbol}
              </button>
            ))}
          </div>

          <label className="pay-field">
            <span className="pay-eyebrow">Amount</span>
            <input
              className="pay-input fam-amount"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>

          {preview !== null && (
            <p className={`fam-preview ${preview.outcome}`}>
              {preview.outcome === "allowed" && (
                <>
                  Pays now.{" "}
                  {Math.max(0, preview.remainingTodayUsd - (preview.usd ?? 0)).toFixed(2)} USD left in
                  today's limit after this.
                </>
              )}
              {preview.outcome === "approval_required" && <>Needs approval. {preview.reason}</>}
              {preview.outcome === "refused" && <>Cannot send. {preview.reason}</>}
            </p>
          )}

          <label className="pay-field">
            <span className="pay-eyebrow">To</span>
            <input
              className="pay-input"
              placeholder="G… Stellar address"
              autoComplete="off"
              spellCheck={false}
              value={recipient}
              onChange={(e) => setRecipient(e.target.value.trim())}
            />
          </label>

          <label className="pay-field">
            <span className="pay-eyebrow">Note (optional)</span>
            <input
              className="pay-input"
              placeholder="School trip"
              maxLength={64}
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
            />
          </label>

          {error !== null && <p className="fam-error">{error}</p>}

          <button
            type="button"
            className="pay-btn blue"
            style={{ width: "100%", marginTop: 18 }}
            disabled={send.isPending || preview?.outcome === "refused"}
            onClick={() => void submit()}
          >
            {send.isPending
              ? "Sending…"
              : preview?.outcome === "approval_required"
                ? "Ask for approval"
                : "Send"}
          </button>
        </>
      )}
    </Sheet>
  );
}
