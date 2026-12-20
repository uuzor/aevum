"use client";

/**
 * Family: one wallet, a limit each, and someone who says yes when it matters.
 *
 * Everything on this screen is read from the API — the role decides which
 * controls appear, and the server decides every amount. The page never computes
 * what is allowed; it shows what the server said.
 */
import { useEffect, useState } from "react";

import { ApiError } from "@/aevum/api";
import type { AccountRole, PayoutRequestView } from "@/aevum/api/types";
import { shortAddress } from "@/aevum/format";
import { formatApiAmount } from "@/aevum/money";
import {
  useAccount,
  useAccountLedger,
  useAccounts,
  useAddMember,
  useApproveRequest,
  useCreateAccount,
  useCreateFamilyWallet,
  useDenyRequest,
  usePayoutRequests,
  useRemoveMember,
} from "@/aevum/queries/useAccounts";
import { useSession } from "@/aevum/queries/useSession";
import { ConnectPrompt } from "@/components/pay/ConnectPrompt";
import { FamilyLimitsSheet } from "@/components/pay/FamilyLimitsSheet";
import { FamilyRequestSheet } from "@/components/pay/FamilyRequestSheet";
import { AlertIcon, CheckIcon, PlusIcon, ShieldIcon, TrashIcon, UsersIcon } from "@/components/pay/icons";

/** The server ranks roles this way; the UI only uses it to hide what would fail. */
const RANK: Record<AccountRole, number> = { viewer: 1, spender: 2, approver: 3, owner: 4 };

const ROLE_LABEL: Record<AccountRole, string> = {
  owner: "Owner",
  approver: "Approver",
  spender: "Spender",
  viewer: "Viewer",
};

const explain = (cause: unknown) =>
  cause instanceof ApiError ? cause.message : cause instanceof Error ? cause.message : "Something went wrong";

const money = (value: number) =>
  value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Vendor amounts arrive with seven decimals; show the money, not the stroops. */
const amount = (value: string): string => {
  try {
    return formatApiAmount(value);
  } catch {
    return value;
  }
};

export default function FamilyPage() {
  // The API session is the gate, not the wallet connection: nothing on this
  // screen signs a transaction, it all goes through the API, and the bearer
  // token is what the server acts on.
  const session = useSession();
  const viewer = session?.address ?? null;
  const accounts = useAccounts();
  const [activeId, setActiveId] = useState<string | null>(null);

  const list = accounts.data ?? [];

  // Land on the first account once the list arrives, and stay on a valid one.
  useEffect(() => {
    if (list.length === 0) return;
    if (activeId === null || !list.some((item) => item.id === activeId)) {
      setActiveId(list[0].id);
    }
  }, [list, activeId]);

  return (
    <>
      <div className="pay-page-title">
        <h1>Family</h1>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          One wallet, a limit each, and an owner who approves what goes over.
        </p>
      </div>

      {session === null ? (
        <ConnectPrompt />
      ) : accounts.isLoading ? (
        <section className="pay-card">
          <p className="pay-sub">Reading your accounts…</p>
        </section>
      ) : accounts.isError ? (
        <section className="pay-card">
          <p className="fam-error">{explain(accounts.error)}</p>
        </section>
      ) : list.length === 0 ? (
        <CreateAccount />
      ) : (
        <>
          {list.length > 1 && (
            <div className="fam-switch" role="tablist" aria-label="Accounts">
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
          {activeId !== null && <AccountPanel key={activeId} id={activeId} viewer={viewer} />}
          <CreateAccount compact />
        </>
      )}
    </>
  );
}

/** A household with nothing in it yet. */
function CreateAccount({ compact = false }: { compact?: boolean }) {
  const create = useCreateAccount();
  const [open, setOpen] = useState(!compact);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"household" | "team">("household");
  const [perTx, setPerTx] = useState("200");
  const [daily, setDaily] = useState("500");
  const [error, setError] = useState<string | null>(null);

  const perTxNumber = Number(perTx);
  const dailyNumber = Number(daily);
  const validLimits =
    Number.isFinite(perTxNumber) && Number.isFinite(dailyNumber) && perTxNumber > 0 && dailyNumber > 0;

  const submit = async () => {
    setError(null);
    try {
      await create.mutateAsync({
        name: name.trim(),
        kind,
        limits: { perTransactionUsd: perTxNumber, dailyUsd: dailyNumber },
      });
      setName("");
      if (compact) setOpen(false);
    } catch (cause) {
      setError(explain(cause));
    }
  };

  if (!open) {
    return (
      <button type="button" className="fam-add" onClick={() => setOpen(true)}>
        <PlusIcon size={16} /> Start another account
      </button>
    );
  }

  return (
    <section className="pay-card" aria-label="Create an account">
      <div className="pay-eyebrow">New account</div>
      <p className="pay-sub" style={{ marginTop: 6 }}>
        A household puts a limit on each member. A team shares one treasury.
      </p>

      <label className="pay-field" style={{ marginTop: 14 }}>
        <span className="pay-eyebrow">Name</span>
        <input
          className="pay-input"
          placeholder="The Santos household"
          maxLength={64}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>

      <div className="fam-assets" role="group" aria-label="Kind">
        {(["household", "team"] as const).map((option) => (
          <button
            key={option}
            type="button"
            className={`fam-asset ${kind === option ? "on" : ""}`}
            aria-pressed={kind === option}
            onClick={() => setKind(option)}
          >
            {option === "household" ? "Household" : "Team"}
          </button>
        ))}
      </div>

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

      {error !== null && <p className="fam-error">{error}</p>}

      <button
        type="button"
        className="pay-btn blue"
        style={{ width: "100%", marginTop: 16 }}
        disabled={create.isPending || name.trim() === "" || !validLimits}
        onClick={() => void submit()}
      >
        {create.isPending ? "Creating…" : "Create account"}
      </button>
    </section>
  );
}

function AccountPanel({ id, viewer }: { id: string; viewer: string | null }) {
  const account = useAccount(id);
  const requests = usePayoutRequests(id, "pending");
  const ledger = useAccountLedger(id);

  const [requesting, setRequesting] = useState(false);
  const [editing, setEditing] = useState(false);

  if (account.isLoading) {
    return (
      <section className="pay-card">
        <p className="pay-sub">Reading the account…</p>
      </section>
    );
  }
  if (account.isError || account.data === undefined) {
    return (
      <section className="pay-card">
        <p className="fam-error">{explain(account.error)}</p>
      </section>
    );
  }

  const data = account.data;
  const rank = RANK[data.role];
  const canApprove = rank >= RANK.approver;
  const canSpend = rank >= RANK.spender;
  const canSetLimits = data.role === "owner";
  const pending = requests.data ?? [];
  const spent = Number(data.spentTodayUsd);
  const daily = data.limits.dailyUsd;
  const used = daily > 0 ? Math.min(100, (spent / daily) * 100) : 0;

  return (
    <>
      <section className="pay-card fam-hero" aria-label={`${data.name} limits`}>
        <div className="fam-hero-top">
          <div>
            <div className="pay-eyebrow">
              {data.kind === "household" ? "Household" : "Team"} · you are {ROLE_LABEL[data.role]}
            </div>
            <h2 className="fam-name">{data.name}</h2>
          </div>
          {canSetLimits && (
            <button type="button" className="pay-ib sm" aria-label="Edit limits" onClick={() => setEditing(true)}>
              <ShieldIcon size={18} />
            </button>
          )}
        </div>

        <div className="fam-spent">
          <b>{money(spent)}</b>
          <span className="pay-sub"> of {money(daily)} USD today</span>
        </div>
        <div className="fam-meter" aria-hidden="true">
          <span style={{ width: `${used}%` }} className={used > 80 ? "hot" : ""} />
        </div>

        <div className="fam-stats">
          <div>
            <span className="pay-eyebrow">Per payout</span>
            <b>{money(data.limits.perTransactionUsd)} USD</b>
          </div>
          <div>
            <span className="pay-eyebrow">Per hour</span>
            <b>{data.limits.hourlyCount} payouts</b>
          </div>
          <div>
            <span className="pay-eyebrow">Assets</span>
            <b>{data.limits.assets.join(", ")}</b>
          </div>
        </div>

        {canSpend && (
          <button
            type="button"
            className="pay-btn blue"
            style={{ width: "100%", marginTop: 18 }}
            disabled={data.wallets.length === 0}
            onClick={() => setRequesting(true)}
          >
            {data.wallets.length === 0 ? "No wallet yet" : "Send from this account"}
          </button>
        )}
      </section>

      <section className="pay-card" aria-label="Waiting for a decision">
        <div className="fam-card-head">
          <h3>
            <AlertIcon size={16} /> {canApprove ? "Waiting for you" : "Waiting for approval"}
          </h3>
          <span className="pay-sub">{pending.length}</span>
        </div>
        {pending.length === 0 ? (
          <p className="pay-sub">Nothing is waiting. Payments inside the limit go straight through.</p>
        ) : (
          <ul className="fam-list">
            {pending.map((request) => (
              <RequestRow
                key={request.id}
                request={request}
                accountId={id}
                canApprove={canApprove}
                viewer={viewer}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="pay-card" aria-label="Wallets">
        <div className="fam-card-head">
          <h3>Wallets</h3>
          {canApprove && <NewWallet accountId={id} />}
        </div>
        {data.wallets.length === 0 ? (
          <p className="pay-sub">
            No wallet yet. Creating one costs about 1 XLM in Stellar reserve and takes a few seconds.
          </p>
        ) : (
          <ul className="fam-list">
            {data.wallets.map((wallet) => (
              <li key={wallet.walletId} className="fam-row">
                <div>
                  <b>{wallet.label ?? "Wallet"}</b>
                  <span className="pay-sub fam-mono">{shortAddress(wallet.address ?? wallet.walletId)}</span>
                </div>
                <div className="fam-row-end">
                  <span className={`fam-tag ${wallet.ceilingEnforced ? "good" : "wait"}`}>
                    {wallet.ceilingEnforced ? "Ceiling on" : (wallet.ceilingState ?? "no ceiling")}
                  </span>
                  <span className={`fam-tag ${wallet.status === "ready" ? "good" : "wait"}`}>{wallet.status}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="pay-card" aria-label="Members">
        <div className="fam-card-head">
          <h3>
            <UsersIcon size={16} /> Members
          </h3>
          <span className="pay-sub">{data.members.length}</span>
        </div>
        <ul className="fam-list">
          {data.members.map((member) => (
            <li key={member.id} className="fam-row">
              <div>
                <b className="fam-mono">
                  {shortAddress(member.address)}
                  {member.address === viewer && <span className="fam-you"> you</span>}
                </b>
              </div>
              <div className="fam-row-end">
                <span className={`fam-tag ${member.role === "owner" ? "owner" : ""}`}>
                  {ROLE_LABEL[member.role]}
                </span>
                {canApprove && member.address !== viewer && (
                  <RemoveMember accountId={id} memberId={member.id} />
                )}
              </div>
            </li>
          ))}
        </ul>
        {canApprove && <AddMember accountId={id} />}
      </section>

      <section className="pay-card" aria-label="Activity">
        <div className="fam-card-head">
          <h3>Activity</h3>
        </div>
        {(ledger.data ?? []).length === 0 ? (
          <p className="pay-sub">Nothing has moved yet.</p>
        ) : (
          <ul className="fam-list">
            {(ledger.data ?? []).map((entry) => (
              <li key={entry.id} className="fam-row">
                <div>
                  <b>
                    {entry.kind === "payout" ? "Payout" : entry.kind === "reserve" ? "Reserve" : entry.kind}
                    {entry.memo !== null && <span className="pay-sub"> · {entry.memo}</span>}
                  </b>
                  <span className="pay-sub">
                    {entry.actor === null ? "system" : shortAddress(entry.actor)} ·{" "}
                    {new Date(entry.created_at).toLocaleString()}
                  </span>
                </div>
                <div className="fam-row-end">
                  <b>
                    {amount(entry.amount)} {entry.asset}
                  </b>
                  {entry.amount_usd !== null && (
                    <span className="pay-sub">{money(Number(entry.amount_usd))} USD</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <FamilyRequestSheet open={requesting} onClose={() => setRequesting(false)} account={data} />
      <FamilyLimitsSheet open={editing} onClose={() => setEditing(false)} account={data} />
    </>
  );
}

function RequestRow({
  request,
  accountId,
  canApprove,
  viewer,
}: {
  request: PayoutRequestView;
  accountId: string;
  canApprove: boolean;
  viewer: string | null;
}) {
  const approve = useApproveRequest(accountId);
  const deny = useDenyRequest(accountId);
  const [error, setError] = useState<string | null>(null);

  const mine = request.requestedBy === viewer;
  const busy = approve.isPending || deny.isPending;

  const run = (action: () => Promise<unknown>) => {
    setError(null);
    action().catch((cause) => setError(explain(cause)));
  };

  return (
    <li className="fam-req">
      <div className="fam-req-top">
        <div>
          <b>
            {amount(request.amount)} {request.asset}
            {request.asset !== "USDC" && (
              <span className="pay-sub"> · {money(Number(request.amountUsd))} USD</span>
            )}
          </b>
          <span className="pay-sub">
            {mine ? "You asked" : shortAddress(request.requestedBy)} → {shortAddress(request.recipientAddress)}
            {request.memo !== null && ` · ${request.memo}`}
          </span>
        </div>
        <span className="fam-tag wait">pending</span>
      </div>

      {request.reason !== null && <p className="fam-req-why">{request.reason}</p>}

      {canApprove &&
        (mine ? (
          // The server refuses this too; saying it here explains the missing buttons.
          <p className="pay-sub">You asked for this, so someone else has to approve it.</p>
        ) : (
          <div className="fam-req-acts">
            <button
              type="button"
              className="fam-act good"
              disabled={busy}
              onClick={() => run(() => approve.mutateAsync(request.id))}
            >
              <CheckIcon size={15} /> Approve and pay
            </button>
            <button
              type="button"
              className="fam-act danger"
              disabled={busy}
              onClick={() => run(() => deny.mutateAsync({ requestId: request.id, reason: "denied from the app" }))}
            >
              Deny
            </button>
          </div>
        ))}

      {error !== null && <p className="fam-error">{error}</p>}
    </li>
  );
}

function AddMember({ accountId }: { accountId: string }) {
  const add = useAddMember(accountId);
  const [open, setOpen] = useState(false);
  const [addr, setAddr] = useState("");
  const [role, setRole] = useState<AccountRole>("spender");
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button type="button" className="fam-add" onClick={() => setOpen(true)}>
        <PlusIcon size={15} /> Add a member
      </button>
    );
  }

  const submit = () => {
    setError(null);
    add
      .mutateAsync({ address: addr.trim(), role })
      .then(() => {
        setAddr("");
        setOpen(false);
      })
      .catch((cause) => setError(explain(cause)));
  };

  return (
    <div className="fam-form">
      <input
        className="pay-input"
        placeholder="G… Stellar address"
        autoComplete="off"
        spellCheck={false}
        value={addr}
        onChange={(e) => setAddr(e.target.value.trim())}
      />
      <div className="fam-assets" role="group" aria-label="Role">
        {(["viewer", "spender", "approver"] as const).map((option) => (
          <button
            key={option}
            type="button"
            className={`fam-asset ${role === option ? "on" : ""}`}
            aria-pressed={role === option}
            onClick={() => setRole(option)}
          >
            {ROLE_LABEL[option]}
          </button>
        ))}
      </div>
      {error !== null && <p className="fam-error">{error}</p>}
      <div className="fam-req-acts">
        <button type="button" className="fam-act good" disabled={add.isPending || addr === ""} onClick={submit}>
          {add.isPending ? "Adding…" : "Add member"}
        </button>
        <button type="button" className="fam-act danger" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function RemoveMember({ accountId, memberId }: { accountId: string; memberId: string }) {
  const remove = useRemoveMember(accountId);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Removing a member is not undoable from this screen, so it asks first.
  if (!confirming) {
    return (
      <button
        type="button"
        className="pay-ib sm"
        aria-label="Remove member"
        onClick={() => setConfirming(true)}
      >
        <TrashIcon size={15} />
      </button>
    );
  }

  return (
    <span className="fam-confirm">
      {error !== null && <span className="fam-error">{error}</span>}
      <button
        type="button"
        className="fam-act danger"
        disabled={remove.isPending}
        onClick={() =>
          remove
            .mutateAsync(memberId)
            .catch((cause) => {
              setError(explain(cause));
              setConfirming(false);
            })
        }
      >
        {remove.isPending ? "Removing…" : "Remove"}
      </button>
      <button type="button" className="fam-act" onClick={() => setConfirming(false)}>
        Keep
      </button>
    </span>
  );
}

function NewWallet({ accountId }: { accountId: string }) {
  const create = useCreateFamilyWallet(accountId);
  const [error, setError] = useState<string | null>(null);

  const run = () => {
    setError(null);
    create.mutateAsync(undefined).catch((cause) => setError(explain(cause)));
  };

  return (
    <>
      <button type="button" className="fam-add inline" disabled={create.isPending} onClick={run}>
        <PlusIcon size={15} /> {create.isPending ? "Creating…" : "New wallet"}
      </button>
      {error !== null && <p className="fam-error">{error}</p>}
    </>
  );
}
