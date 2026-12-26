"use client";

/**
 * Agent cards.
 *
 * A card is a smart account this device owns with a passkey. An agent is a key
 * with a rule on that account: one asset, one limit, checked by the contract on
 * every charge. Everything here either asks for the passkey — deploy the account,
 * put an agent's rule on it, take it away — or shows what the chain says. The
 * server records; the contract decides.
 */
import { useEffect, useState } from "react";

import { ApiError } from "@/aevum/api";
import type { CardAgentView, CardChargeView, CardView } from "@/aevum/api/types";
import { deployCard, installAgent, removeAgent } from "@/aevum/cards/kit";
import { shortAddress } from "@/aevum/format";
import { useAccounts } from "@/aevum/queries/useAccounts";
import {
  useActivateCard,
  useCard,
  useCardNetwork,
  useCardSwitch,
  useCards,
  useConfirmAgent,
  useCreateCard,
  useFundCard,
  useIssueAgent,
  useRevokeAgent,
} from "@/aevum/queries/useCards";
import { useSession } from "@/aevum/queries/useSession";
import { ConnectPrompt } from "@/components/pay/ConnectPrompt";
import { CopyButton } from "@/components/pay/CopyButton";
import { PlusIcon, ShieldIcon, WalletIcon } from "@/components/pay/icons";

const LEDGERS_PER_DAY = 17_280;

const explain = (cause: unknown) =>
  cause instanceof ApiError ? cause.message : cause instanceof Error ? cause.message : "Something went wrong";

/** A limit per day is what a person means; the chain counts ledgers. */
function periodLabel(ledgers: number): string {
  const days = Math.round((ledgers / LEDGERS_PER_DAY) * 10) / 10;
  if (days >= 6.5 && days <= 7.5) return "week";
  if (days >= 1) return days === 1 ? "day" : `${days} days`;
  return `${Math.max(1, Math.round((ledgers / LEDGERS_PER_DAY) * 24))}h`;
}

export default function CardsPage() {
  const session = useSession();
  const accounts = useAccounts();
  const [activeId, setActiveId] = useState<string | null>(null);

  const list = accounts.data ?? [];

  useEffect(() => {
    if (list.length === 0) return;
    if (activeId === null || !list.some((item) => item.id === activeId)) setActiveId(list[0].id);
  }, [list, activeId]);

  return (
    <>
      <div className="pay-page-title">
        <h1>Agent cards</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          A card you fund. An agent that spends. A limit the contract enforces, not us.
        </p>
      </div>

      {session === null ? (
        <ConnectPrompt />
      ) : accounts.isLoading ? (
        <section className="pay-card">
          <p className="pay-sub">Reading your accounts…</p>
        </section>
      ) : list.length === 0 ? (
        <section className="pay-card">
          <p className="pay-sub">
            A card hangs off an account. Start one on <strong>Family</strong> and come back.
          </p>
        </section>
      ) : (
        <>
          {list.length > 1 && (
            <div className="cards-switch" role="tablist" aria-label="Accounts">
              {list.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={item.id === activeId}
                  className={`fam-asset ${item.id === activeId ? "on" : ""}`}
                  onClick={() => setActiveId(item.id)}
                >
                  {item.name}
                </button>
              ))}
            </div>
          )}
          {activeId !== null && <CardPanel key={activeId} accountId={activeId} />}
        </>
      )}
    </>
  );
}

function CardPanel({ accountId }: { accountId: string }) {
  const cards = useCards(accountId);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = cards.data ?? [];

  useEffect(() => {
    if (list.length === 0) return;
    if (openId === null || !list.some((card) => card.id === openId)) setOpenId(list[0].id);
  }, [list, openId]);

  return (
    <div className="cards-stack">
      {cards.isError && (
        <section className="pay-card">
          <p className="fam-error">{explain(cards.error)}</p>
        </section>
      )}

      {list.map((card) => (
        <CardSection
          key={card.id}
          accountId={accountId}
          cardId={card.id}
          open={openId === card.id}
          onOpen={() => setOpenId(card.id)}
          summary={card}
        />
      ))}

      <NewCard accountId={accountId} />
    </div>
  );
}

function StatePill({ state }: { state: string }) {
  const tone = state === "active" ? "ok" : state === "frozen" ? "warn" : state === "revoked" ? "bad" : "mute";
  return <span className={`cards-pill ${tone}`}>{state}</span>;
}

function CardSection({
  accountId,
  cardId,
  open,
  onOpen,
  summary,
}: {
  accountId: string;
  cardId: string;
  open: boolean;
  onOpen: () => void;
  summary: CardView;
}) {
  const detail = useCard(accountId, open ? cardId : null);
  const card = detail.data ?? summary;

  return (
    <section className="pay-card cards-item" aria-label={card.label}>
      <button type="button" className="cards-head" onClick={onOpen} aria-expanded={open}>
        <div>
          <div className="pay-eyebrow">{card.asset.code} card</div>
          <div className="cards-name">{card.label}</div>
        </div>
        <div className="cards-head-right">
          <span className="cards-balance">
            {card.balance === null ? "—" : card.balance} {card.asset.code}
          </span>
          <StatePill state={card.state} />
        </div>
      </button>

      {open && (
        <>
          {card.smartAccount !== null && (
            <div className="cards-address">
              <span className="pay-eyebrow">Card account</span>
              <span className="cards-mono">{shortAddress(card.smartAccount)}</span>
              <CopyButton value={card.smartAccount} />
            </div>
          )}

          {card.state === "pending" ? (
            <PendingCard accountId={accountId} cardId={cardId} label={card.label} />
          ) : (
            <>
              <CardControls accountId={accountId} cardId={cardId} state={card.state} />
              <Agents accountId={accountId} cardId={cardId} agents={card.agents} cardState={card.state} />
              <Activity charges={detail.data?.charges ?? []} />
            </>
          )}
        </>
      )}
    </section>
  );
}

/** A card exists in Postgres but has no account yet: the passkey step is missing. */
function PendingCard({ accountId, cardId, label }: { accountId: string; cardId: string; label: string }) {
  const network = useCardNetwork();
  const activate = useActivateCard(accountId, cardId);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (network.data === undefined) return;
    setError(null);
    try {
      const deployed = await deployCard(network.data, label, setStep);
      setStep("Recording the account");
      await activate.mutateAsync(deployed);
      setStep(null);
    } catch (cause) {
      setError(explain(cause));
      setStep(null);
    }
  };

  return (
    <div className="cards-pending">
      <p className="pay-sub">
        This card has no account on chain yet. Your passkey creates it, and the key never leaves this device.
      </p>
      {error !== null && <p className="fam-error">{error}</p>}
      <button type="button" className="cards-primary" onClick={run} disabled={step !== null || network.isLoading}>
        {step ?? "Create the account with my passkey"}
      </button>
    </div>
  );
}

function CardControls({
  accountId,
  cardId,
  state,
}: {
  accountId: string;
  cardId: string;
  state: string;
}) {
  const fund = useFundCard(accountId, cardId);
  const freeze = useCardSwitch(accountId, cardId, "freeze");
  const unfreeze = useCardSwitch(accountId, cardId, "unfreeze");
  const [amount, setAmount] = useState("5");
  const [error, setError] = useState<string | null>(null);
  const busy = fund.isPending || freeze.isPending || unfreeze.isPending;

  const topUp = async () => {
    setError(null);
    try {
      await fund.mutateAsync(amount.trim());
    } catch (cause) {
      setError(explain(cause));
    }
  };

  const toggle = async () => {
    setError(null);
    try {
      if (state === "frozen") await unfreeze.mutateAsync();
      else await freeze.mutateAsync();
    } catch (cause) {
      setError(explain(cause));
    }
  };

  return (
    <div className="cards-controls">
      <label className="pay-field cards-fund">
        <span className="pay-eyebrow">Fund this card</span>
        <div className="cards-inline">
          <input
            className="pay-input"
            inputMode="decimal"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            aria-label="Amount to add"
          />
          <button type="button" className="cards-primary" onClick={topUp} disabled={busy}>
            {fund.isPending ? "Adding…" : "Add"}
          </button>
        </div>
      </label>

      <button
        type="button"
        className={`cards-ghost ${state === "frozen" ? "" : "danger"}`}
        onClick={toggle}
        disabled={busy}
      >
        <ShieldIcon size={16} />
        {state === "frozen" ? "Unfreeze card" : "Freeze card"}
      </button>

      <p className="pay-sub cards-note">
        The card holds its own money. Freezing stops every agent at once; revoking one agent returns what is left to
        you.
      </p>
      {error !== null && <p className="fam-error">{error}</p>}
    </div>
  );
}

function Agents({
  accountId,
  cardId,
  agents,
  cardState,
}: {
  accountId: string;
  cardId: string;
  agents: CardAgentView[];
  cardState: string;
}) {
  return (
    <div className="cards-agents">
      <div className="cards-sub-head">
        <div className="pay-eyebrow">Agents</div>
        <span className="pay-sub">{agents.length === 0 ? "none yet" : `${agents.length} on this card`}</span>
      </div>

      {agents.map((agent) => (
        <AgentRow key={agent.id} accountId={accountId} cardId={cardId} agent={agent} />
      ))}

      {cardState === "active" && <NewAgent accountId={accountId} cardId={cardId} />}
    </div>
  );
}

function AgentRow({
  accountId,
  cardId,
  agent,
}: {
  accountId: string;
  cardId: string;
  agent: CardAgentView;
}) {
  const network = useCardNetwork();
  const revoke = useRevokeAgent(accountId, cardId);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const limit = Number(agent.limit);
  const spent = Number(agent.spent);
  const used = limit > 0 ? Math.min(1, spent / limit) : 0;

  const pull = async () => {
    if (network.data === undefined) return;
    setError(null);
    try {
      if (agent.ruleId !== null) await removeAgent(network.data, agent.ruleId, setStep);
      setStep("Recording the revocation");
      await revoke.mutateAsync(agent.id);
      setStep(null);
    } catch (cause) {
      setError(explain(cause));
      setStep(null);
    }
  };

  return (
    <div className="cards-agent">
      <div className="cards-agent-top">
        <div>
          <div className="cards-name">{agent.label}</div>
          <div className="cards-mono pay-sub">{shortAddress(agent.address)}</div>
        </div>
        <div className="cards-agent-right">
          <span className="cards-limit">
            {agent.limit} <span className="pay-sub">/ {periodLabel(agent.periodLedgers)}</span>
          </span>
          <span className={`cards-pill ${agentTone(agent)}`}>{agentWord(agent)}</span>
        </div>
      </div>

      <div className="cards-meter" role="img" aria-label={`${agent.spent} of ${agent.limit} spent`}>
        <span style={{ width: `${Math.round(used * 100)}%` }} />
      </div>
      <div className="cards-meter-note pay-sub">{agent.spent} of {agent.limit} spent</div>

      {error !== null && <p className="fam-error">{error}</p>}

      {agent.state !== "revoked" && (
        <div className="cards-agent-actions">
          <button type="button" className="cards-ghost danger" onClick={pull} disabled={step !== null}>
            {step ?? "Revoke"}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Issuing and installing are one flow on purpose: the grant — the key, the
 * limit — exists only in the response that creates the agent, so a half-finished
 * install is better restarted than resumed from a stale copy.
 */
function NewAgent({ accountId, cardId }: { accountId: string; cardId: string }) {
  const network = useCardNetwork();
  const issue = useIssueAgent(accountId, cardId);
  const confirm = useConfirmAgent(accountId, cardId);
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("Scout");
  const [limit, setLimit] = useState("3");
  const [secret, setSecret] = useState<string | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    if (network.data === undefined) return;
    setError(null);
    try {
      const issued = await issue.mutateAsync({ label: label.trim(), limit: limit.trim() });
      setSecret(issued.secret);
      const ruleId = await installAgent(network.data, issued.grant, issued.grant.contextContract, setStep);
      setStep("Recording the rule");
      await confirm.mutateAsync({ agentId: issued.agent.id, ruleId });
      setStep(null);
    } catch (cause) {
      setError(explain(cause));
      setStep(null);
    }
  };

  if (!open) {
    return (
      <button type="button" className="fam-add" onClick={() => setOpen(true)}>
        <PlusIcon size={16} /> Add an agent
      </button>
    );
  }

  return (
    <div className="cards-new-agent">
      <p className="pay-sub">
        An agent is a key with a limit. It signs its own charges, and the contract refuses anything past the limit —
        including us.
      </p>

      <label className="pay-field">
        <span className="pay-eyebrow">Name</span>
        <input className="pay-input" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
      </label>
      <label className="pay-field">
        <span className="pay-eyebrow">Limit per day</span>
        <input className="pay-input" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} />
      </label>

      {error !== null && <p className="fam-error">{error}</p>}

      {secret !== null && (
        <div className="cards-secret">
          <div className="pay-eyebrow">Agent key — shown once</div>
          <div className="cards-inline">
            <code className="cards-mono cards-key">{secret}</code>
            <CopyButton value={secret} />
          </div>
          <p className="pay-sub">
            Hand this to the agent. It can spend up to the limit and nothing else. It cannot raise the limit, and
            revoking returns what is left to you.
          </p>
        </div>
      )}

      <div className="cards-agent-actions">
        <button
          type="button"
          className="cards-primary"
          onClick={create}
          disabled={step !== null || issue.isPending || secret !== null}
        >
          {step ?? (issue.isPending ? "Issuing…" : "Issue and authorise with passkey")}
        </button>
        <button type="button" className="cards-ghost" onClick={() => setOpen(false)} disabled={step !== null}>
          Done
        </button>
      </div>
    </div>
  );
}

function Activity({ charges }: { charges: CardChargeView[] }) {
  if (charges.length === 0) {
    return (
      <div className="cards-activity">
        <div className="pay-eyebrow">Spending</div>
        <p className="pay-sub">Nothing charged yet. An agent spends with its key, not with a login.</p>
      </div>
    );
  }

  return (
    <div className="cards-activity">
      <div className="pay-eyebrow">Spending</div>
      <ul className="cards-feed">
        {charges.map((charge) => (
          <li key={charge.id} className="cards-charge">
            <span className={`cards-dot ${charge.state}`} aria-hidden />
            <div className="cards-charge-main">
              <span className="cards-charge-amount">{charge.amount}</span>
              <span className="pay-sub cards-mono">{shortAddress(charge.destination)}</span>
            </div>
            <div className="cards-charge-meta">
              <span className={`cards-pill ${toneFor(charge.state)}`}>{charge.refusalCode ?? charge.state}</span>
              <span className="pay-sub cards-when">{when(charge.createdAt)}</span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A revoked agent is off the account whatever the contract still holds. */
function agentWord(agent: CardAgentView): string {
  if (agent.state === "revoked") return "revoked";
  return agent.onChain?.rulePresent === true ? "on chain" : "no rule";
}

function agentTone(agent: CardAgentView): string {
  if (agent.state === "revoked") return "bad";
  return agent.onChain?.rulePresent === true ? "ok" : "mute";
}

function when(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function toneFor(state: CardChargeView["state"]): string {
  if (state === "settled") return "ok";
  if (state === "refused") return "warn";
  if (state === "failed") return "bad";
  return "mute";
}

function NewCard({ accountId }: { accountId: string }) {
  const create = useCreateCard(accountId);
  const [label, setLabel] = useState("Research agent");
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    try {
      await create.mutateAsync({ label: label.trim(), asset: "XLM" });
    } catch (cause) {
      setError(explain(cause));
    }
  };

  return (
    <section className="pay-card cards-new">
      <div className="pay-eyebrow">New card</div>
      <p className="pay-sub" style={{ marginTop: 6 }}>
        A prepaid account for software. You fund it, an agent spends from it, and a contract holds the limit.
      </p>
      <label className="pay-field" style={{ marginTop: 14 }}>
        <span className="pay-eyebrow">Name</span>
        <input className="pay-input" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
      </label>
      {error !== null && <p className="fam-error">{error}</p>}
      <button type="button" className="cards-primary" onClick={submit} disabled={create.isPending}>
        <WalletIcon size={16} /> {create.isPending ? "Creating…" : "Create card"}
      </button>
    </section>
  );
}
