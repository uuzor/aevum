"use client";

import { txUrl } from "@aevum-kit/aevum";
import { useState } from "react";
import { parseAbi, type Address } from "viem";
import { useAccount, usePublicClient, useReadContracts, useWriteContract } from "wagmi";
import { AgentCard } from "@/components/pay/AgentCard";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { Avatar } from "@/components/pay/Avatar";
import { CreateSessionSheet } from "@/components/pay/CreateSessionSheet";
import { AlertIcon, KeyIcon, PlusIcon } from "@/components/pay/icons";
import { explain } from "@/lib/errors";
import { useNetwork } from "@/lib/network";
import { money, shortAddress } from "@/lib/pay/format";
import { vaultAbi, useAgentSpend, useSessions, type SessionInfo } from "@/lib/pay/useSessions";

const namesReverseAbi = parseAbi(["function reverse(address owner) view returns (string)"]);

function timeLeft(expiresAt: number) {
  const diff = expiresAt - Math.floor(Date.now() / 1000);
  if (diff <= 0) return "Expired";
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const mins = Math.floor((diff % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${mins}m left`;
  return `${Math.max(1, mins)}m left`;
}

function CapBar({ label, spent, cap }: { label: string; spent: number; cap: number }) {
  const pct = cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : 0;
  return (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--pay-sub)" }}>
        <span>{label}</span>
        <span className="num">
          {money(spent)} / {money(cap)} tUSD8
        </span>
      </div>
      <div
        aria-hidden="true"
        style={{ height: 6, borderRadius: 999, background: "var(--pay-surface-3)", marginTop: 6, overflow: "hidden" }}
      >
        <div style={{ width: `${pct}%`, height: "100%", borderRadius: 999, background: "var(--pay-accent)" }} />
      </div>
    </div>
  );
}

export default function AgentsPage() {
  const { net } = useNetwork();
  const { address, isConnected } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient({ chainId: net.chain.id });
  const { configured, sessions, isLoading, refetch } = useSessions();

  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<bigint | null>(null);

  const displaySessions = sessions;
  const sessionIds = displaySessions.map((s) => s.id);
  const { spends, isLoading: spendsLoading } = useAgentSpend(sessionIds);

  const reverseRead = useReadContracts({
    contracts: displaySessions.map((s) => ({
      address: net.names!,
      abi: namesReverseAbi,
      functionName: "reverse" as const,
      args: [s.agent] as const,
      chainId: net.chain.id,
    })),
    query: { enabled: Boolean(net.names && displaySessions.length > 0) },
  });
  const agentLabel = (index: number, agent: Address) => {
    const entry = reverseRead.data?.[index];
    const name = entry?.status === "success" ? (entry.result as string) : "";
    return name ? `@${name}` : shortAddress(agent);
  };

  const act = async (session: SessionInfo, kind: "pause" | "resume" | "revoke") => {
    if (!net.vault || !client) return;
    setBusyId(`${session.id}-${kind}`);
    setError(null);
    try {
      const hash = await writeContractAsync({
        address: net.vault,
        abi: vaultAbi,
        functionName: kind === "revoke" ? "revokeSession" : "pauseSession",
        args: kind === "revoke" ? [session.id] : [session.id, kind === "pause"],
        chainId: net.chain.id,
      } as Parameters<typeof writeContractAsync>[0]);
      await client.waitForTransactionReceipt({ hash });
      setConfirmRevoke(null);
      refetch();
    } catch (err) {
      setError(explain(err));
    } finally {
      setBusyId(null);
    }
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const needsYou = displaySessions.flatMap((session, index) => {
    const rows: { key: string; text: string; action?: React.ReactNode }[] = [];
    if (session.status === "paused") {
      rows.push({
        key: `${session.id}-paused`,
        text: `${agentLabel(index, session.agent)} is paused and cannot spend.`,
        action: (
          <button type="button" className="pay-link" disabled={busyId !== null} onClick={() => void act(session, "resume")}>
            Resume
          </button>
        ),
      });
    }
    if (session.status === "active" && session.expiresAt - nowSec < 86_400) {
      rows.push({
        key: `${session.id}-expiring`,
        text: `${agentLabel(index, session.agent)} expires in ${timeLeft(session.expiresAt)}.`,
      });
    }
    if (
      (session.status === "active" || session.status === "paused") &&
      session.dailyCap > 0 &&
      session.remainingToday / session.dailyCap < 0.2
    ) {
      rows.push({
        key: `${session.id}-low`,
        text: `${agentLabel(index, session.agent)} has little of today's budget left (${money(session.remainingToday)} tUSD8).`,
      });
    }
    return rows;
  });

  if (!configured) {
    return (
      <>
        <div className="pay-page-title">
          <h1>Agents</h1>
        </div>
        <section className="pay-card">
          <h2 style={{ fontSize: 19, fontWeight: 600 }}>SessionVault not configured here</h2>
          <p className="pay-sub" style={{ marginTop: 8 }}>
            Set <span className="pay-kbd">NEXT_PUBLIC_VAULT_{net.key.toUpperCase()}</span> in{" "}
            <span className="pay-kbd">web/.env.local</span> to your deployed SessionVault on this network.
          </p>
        </section>
      </>
    );
  }

  return (
    <>
      <div className="pay-page-title">
        <h1>Agents</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          Budgets you control. Agents spend inside caps you set — pause or revoke anytime.
        </p>
      </div>

      {isConnected ? (
        <AgentCard sessions={displaySessions} spends={spends} />
      ) : (
        <section className="pay-card" aria-label="Connect wallet">
          <p className="pay-sub" style={{ marginBottom: 14 }}>
            Connect your wallet to see your agent sessions and budgets. Nothing is shown until then — there is no
            demo session.
          </p>
          <ConnectWalletButton wide label="Connect wallet to manage agents" />
        </section>
      )}

      {isConnected && (
        <button type="button" className="pay-btn blue wide" onClick={() => setCreating(true)}>
          <PlusIcon size={17} /> New agent session
        </button>
      )}

      {needsYou.length > 0 && (
        <section className="pay-card" aria-label="Needs your attention">
          <div className="pay-sec-head">
            <h2>Needs you</h2>
          </div>
          <div className="pay-list">
            {needsYou.map((row) => (
              <div className="pay-row" key={row.key}>
                <span className="pay-av icon">
                  <AlertIcon size={17} />
                </span>
                <div className="pay-row-main">
                  <div className="pay-row-note" style={{ color: "var(--pay-ink)", fontSize: 13.5 }}>
                    {row.text}
                  </div>
                </div>
                {row.action}
              </div>
            ))}
          </div>
        </section>
      )}

      {isLoading ? (
        <section className="pay-card" aria-live="polite">
          <p className="pay-sub">Loading your sessions…</p>
        </section>
      ) : isConnected && sessions.length === 0 ? (
        <section className="pay-card">
          <div className="pay-empty">
            <p>No agent sessions yet.</p>
            <span className="pay-sub">Create one to let an agent spend inside caps you control.</span>
          </div>
        </section>
      ) : (
        displaySessions.map((session, index) => {
          const label = agentLabel(index, session.agent);
          const spentToday = Math.max(0, session.dailyCap - session.remainingToday);
          const busyPause = busyId === `${session.id}-pause`;
          const busyResume = busyId === `${session.id}-resume`;
          const busyRevoke = busyId === `${session.id}-revoke`;
          const live = session.status === "active" || session.status === "paused";
          return (
            <section className="pay-card" key={session.id.toString()} aria-label={`Session ${session.id}`}>
              <div className="pay-savings" style={{ alignItems: "flex-start" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                  <Avatar name={label} hue={Number(session.agent.slice(2, 6)) % 360 || 218} size={42} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 16, fontWeight: 600, letterSpacing: "-0.02em" }}>{label}</div>
                    <div className="pay-addr" style={{ fontSize: 11.5 }}>
                      {shortAddress(session.agent)} · expires {timeLeft(session.expiresAt)}
                    </div>
                  </div>
                </div>
                <span className={`pay-chip${session.status === "active" ? "" : ""}`} style={session.status === "revoked" || session.status === "expired" ? { opacity: 0.6 } : undefined}>
                  {session.status === "active" ? "Active" : session.status === "paused" ? "Paused" : session.status === "revoked" ? "Revoked" : "Expired"}
                </span>
              </div>

              <CapBar label="Today" spent={spentToday} cap={session.dailyCap} />
              <CapBar label="Lifetime" spent={session.spentTotal} cap={session.totalCap} />

              <div className="pay-rows" style={{ marginTop: 14 }}>
                <div className="r">
                  <span>Per payment max</span>
                  <b>{money(session.perPaymentCap)} tUSD8</b>
                </div>
                <div className="r">
                  <span>Recipients</span>
                  <b>{session.allowAnyRecipient ? "Any" : "Allowlist only"}</b>
                </div>
                <div className="r">
                  <span>Remaining today</span>
                  <b>{money(session.remainingToday)} tUSD8</b>
                </div>
              </div>

              {isConnected && live && (
                <div className="pay-acts" style={{ gridTemplateColumns: "1fr 1fr" }}>
                  {session.paused ? (
                    <button type="button" className="pay-btn dark" disabled={busyId !== null} onClick={() => void act(session, "resume")}>
                      {busyResume ? "Resuming…" : "Resume"}
                    </button>
                  ) : (
                    <button type="button" className="pay-btn dark" disabled={busyId !== null} onClick={() => void act(session, "pause")}>
                      {busyPause ? "Pausing…" : "Pause"}
                    </button>
                  )}
                  {confirmRevoke === session.id ? (
                    <button type="button" className="pay-btn blue" disabled={busyId !== null} onClick={() => void act(session, "revoke")}>
                      {busyRevoke ? "Revoking…" : "Confirm revoke"}
                    </button>
                  ) : (
                    <button type="button" className="pay-btn ghost" disabled={busyId !== null} onClick={() => setConfirmRevoke(session.id)}>
                      Revoke
                    </button>
                  )}
                </div>
              )}
              {confirmRevoke === session.id && (
                <p className="pay-sub" style={{ marginTop: 10, fontSize: 12.5 }}>
                  Revoking stops this agent permanently. Your remaining vault balance stays yours to withdraw.
                </p>
              )}
            </section>
          );
        })
      )}

      <section className="pay-card" aria-label="Recent agent spend">
        <div className="pay-sec-head">
          <h2>Recent agent spend</h2>
        </div>
        {spendsLoading ? (
          <div className="pay-empty" aria-live="polite">
            <p>Loading agent spend…</p>
          </div>
        ) : spends.length === 0 ? (
          <div className="pay-empty">
            <p>No agent spends yet.</p>
            <span className="pay-sub">Payments your agents make inside their caps appear here.</span>
          </div>
        ) : (
          <div className="pay-list">
            {spends.map((spend) => (
              <div className="pay-row" key={spend.hash}>
                <span className="pay-av icon">
                  <KeyIcon size={17} />
                </span>
                <div className="pay-row-main">
                  <div className="pay-row-title">{spend.memo || "Agent payment"}</div>
                  <div className="pay-row-note">
                    Session #{spend.sessionId.toString()} → {shortAddress(spend.recipient)}
                  </div>
                </div>
                <div className="pay-row-amt">
                  <span className="a">−{money(spend.amount)}</span>
                  <a className="st" href={txUrl(spend.hash)} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
                    {new Date(spend.timestamp * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false })} ↗
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {error && (
        <p style={{ textAlign: "center", fontSize: 13, color: "var(--pay-down)" }} role="alert">
          {error}
        </p>
      )}

      <CreateSessionSheet
        open={creating}
        onClose={() => setCreating(false)}
        vault={net.vault}
        chainId={net.chain.id}
        onCreated={() => refetch()}
      />
    </>
  );
}
