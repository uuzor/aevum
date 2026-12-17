"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, CheckIcon } from "./icons";

interface SlideToConfirmProps {
  label: string;
  releaseLabel?: string;
  doneLabel?: string;
  disabled?: boolean;
  onConfirm: () => void | Promise<void>;
}

/**
 * The commit gesture from send.html / transfer.html: drag the thumb to the end.
 * Keyboard users can press and hold Enter or Space on the thumb instead of dragging.
 */
export function SlideToConfirm({ label, releaseLabel, doneLabel = "Done", disabled, onConfirm }: SlideToConfirmProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLButtonElement>(null);
  const startX = useRef(0);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [x, setX] = useState(0);
  const [max, setMax] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const measure = useCallback(() => {
    const width = trackRef.current?.clientWidth ?? 0;
    setMax(Math.max(0, width - 58));
  }, []);

  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure]);

  useEffect(() => {
    return () => {
      if (holdTimer.current) clearTimeout(holdTimer.current);
    };
  }, []);

  const commit = useCallback(async () => {
    if (done || busy || disabled) return;
    setBusy(true);
    setX(max);
    try {
      await onConfirm();
      setDone(true);
    } catch {
      // A failed send (cancelled in the wallet, reverted, no gas) must hand the
      // gesture back so the user can retry instead of showing a false success.
      setX(0);
      setArmed(false);
    } finally {
      setBusy(false);
    }
  }, [busy, disabled, done, max, onConfirm]);

  const onPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || done || busy) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    startX.current = event.clientX - x;
    setDragging(true);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragging || !max) return;
    const next = Math.min(max, Math.max(0, event.clientX - startX.current));
    setX(next);
    setArmed(next / max >= 0.65);
  };

  const onPointerUp = () => {
    if (!dragging) return;
    setDragging(false);
    setArmed(false);
    if (max && x / max >= 0.85) void commit();
    else setX(0);
  };

  const startHold = () => {
    if (disabled || done || busy || holdTimer.current) return;
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      void commit();
    }, 600);
  };

  const stopHold = () => {
    if (!holdTimer.current) return;
    clearTimeout(holdTimer.current);
    holdTimer.current = null;
  };

  const ratio = max ? x / max : 0;

  return (
    <div
      ref={trackRef}
      className={`pay-slide${dragging ? " dragging" : ""}${done ? " done" : ""}${disabled ? " disabled" : ""}`}
    >
      <div className="fill" style={{ width: done ? "100%" : `${Math.round(ratio * 100)}%` }} />
      <span className="lbl" aria-live="polite">
        {done ? <b>{doneLabel}</b> : armed ? <b>{releaseLabel ?? label}</b> : label}
      </span>
      <button
        ref={thumbRef}
        type="button"
        className="thumb"
        style={{ transform: `translateX(${x}px)` }}
        aria-label={`${label}. Drag to the end, or press and hold Enter.`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            startHold();
          }
        }}
        onKeyUp={stopHold}
        onBlur={stopHold}
        disabled={disabled || done || busy}
      >
        {done ? <CheckIcon size={22} /> : <ArrowRight size={22} />}
      </button>
    </div>
  );
}
