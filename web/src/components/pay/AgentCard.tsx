"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { money } from "@/lib/pay/format";
import type { AgentSpend, SessionInfo } from "@/lib/pay/useSessions";
import { KeyIcon, TrendIcon, WalletIcon } from "./icons";

/**
 * The agent budget card: two faces like the balance card.
 * Face A — what agents can still spend today. Face B — what they spent today.
 */
export function AgentCard({ sessions, spends }: { sessions: SessionInfo[]; spends: AgentSpend[] }) {
  const [view, setView] = useState<"budget" | "spent">("budget");
  const [animating, setAnimating] = useState(false);
  const [viewHeight, setViewHeight] = useState<number>();
  const viewRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const measure = () => setViewHeight(el.getBoundingClientRect().height);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [view, sessions.length]);

  useEffect(() => {
    setAnimating(true);
    const id = window.setTimeout(() => setAnimating(false), 480);
    return () => window.clearTimeout(id);
  }, [view]);

  const live = sessions.filter((s) => s.status === "active");
  const availableToday = live.reduce((sum, s) => sum + s.remainingToday, 0);
  const spentToday = sessions
    .filter((s) => s.status === "active" || s.status === "paused")
    .reduce((sum, s) => sum + Math.max(0, s.dailyCap - s.remainingToday), 0);
  const onFlow = view === "spent";

  return (
    <section className="pay-card" aria-label={onFlow ? "Agent spend today" : "Agent budget today"}>
      <div className="pay-bal-top">
        <div className="pay-bal-label">{onFlow ? "Agent spend today" : "Agent budget today"}</div>
        <div className="pay-bal-right">
          <button
            type="button"
            className="pay-ib"
            aria-label={onFlow ? "Show remaining budget" : "Show spend today"}
            onClick={() => setView(onFlow ? "budget" : "spent")}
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
                <span className="num">{money(spentToday)}</span>
                <span className="tick">tUSD8</span>
              </div>
              {spends.length > 0 ? (
                <div className="pay-list" style={{ marginTop: 8 }}>
                  {spends.slice(0, 3).map((spend) => (
                    <div className="pay-row" key={spend.hash}>
                      <span className="pay-av icon">
                        <KeyIcon size={16} />
                      </span>
                      <div className="pay-row-main">
                        <div className="pay-row-title">{spend.memo || "Agent payment"}</div>
                        <div className="pay-row-note">Session #{spend.sessionId.toString()}</div>
                      </div>
                      <div className="pay-row-amt">
                        <span className="a">−{money(spend.amount)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="pay-chip" style={{ marginTop: 10 }}>No agent spends yet</div>
              )}
            </>
          ) : (
            <>
              <div className="pay-amt">
                <span className="num">{money(availableToday)}</span>
                <span className="tick">tUSD8</span>
              </div>
              <div className="pay-chip" style={{ marginTop: 10 }}>
                {live.length} active session{live.length === 1 ? "" : "s"} · caps enforced on-chain
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
