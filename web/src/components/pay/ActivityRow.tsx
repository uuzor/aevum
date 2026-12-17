import { txUrl } from "@aevum-kit/aevum";
import { signedMoney, txnAmount, txnTitle } from "@/lib/pay/format";
import type { Contact, Txn } from "@/lib/pay/types";
import { Avatar } from "./Avatar";
import { ReceiveIcon, SwapIcon } from "./icons";

const kindLabel: Record<Txn["kind"], string> = {
  send: "Sent",
  receive: "Received",
  deposit: "Added",
  "move-in": "From Main",
  "move-out": "To Savings",
};

export function ActivityRow({ txn, contact }: { txn: Txn; contact?: Contact }) {
  const incoming = txnAmount(txn) > 0;
  const pending = txn.status === "pending";

  const mark =
    txn.kind === "deposit" ? (
      <ReceiveIcon size={18} />
    ) : txn.kind === "move-in" || txn.kind === "move-out" ? (
      <SwapIcon size={18} />
    ) : null;

  return (
    <div className="pay-row">
      {contact ? <Avatar contact={contact} /> : <span className="pay-av icon">{mark}</span>}
      <div className="pay-row-main">
        <div className="pay-row-title">{contact?.name ?? txnTitle(txn)}</div>
        <div className="pay-row-note">
          {contact?.handle ? `${contact.handle}${txn.note ? ` · ${txn.note}` : ""}` : txn.note ?? kindLabel[txn.kind]}
        </div>
      </div>
      <div className="pay-row-amt">
        <span className={`a${incoming ? " in" : ""}`}>{signedMoney(txn.amount)}</span>
        {txn.hash ? (
          <a className="st" href={txUrl(txn.hash)} target="_blank" rel="noreferrer" style={{ textDecoration: "none" }}>
            {pending ? (
              <>
                <i className="d" aria-hidden="true" />
                Pending
              </>
            ) : (
              txn.time
            )}{" "}
            ↗
          </a>
        ) : (
          <span className="st">
            {pending ? (
              <>
                <i className="d" aria-hidden="true" />
                Pending
              </>
            ) : (
              txn.time
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/** Groups transactions by their precomputed day label, newest first. */
export function groupByDay(txns: Txn[]) {
  const groups: { day: string; items: Txn[] }[] = [];
  for (const txn of txns) {
    const last = groups[groups.length - 1];
    if (last && last.day === txn.when) last.items.push(txn);
    else groups.push({ day: txn.when, items: [txn] });
  }
  return groups;
}
