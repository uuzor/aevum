"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { isAddress } from "viem";
import { Avatar } from "@/components/pay/Avatar";
import { ConnectWalletButton } from "@/components/pay/ConnectWalletButton";
import { CloseIcon } from "@/components/pay/icons";
import { SlideToConfirm } from "@/components/pay/SlideToConfirm";
import { explain } from "@/lib/errors";
import { money, shortAddress } from "@/lib/pay/format";
import { usePay } from "@/lib/pay/store";
import { useHandleLookup } from "@/lib/pay/useHandleLookup";

function ReviewScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const { contacts, balances, addContact, send, live, connected } = usePay();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const to = params.get("to") ?? "";
  const amount = Number.parseFloat(params.get("amount") ?? "");
  const note = params.get("note") ?? "";
  const handleParam = params.get("handle") ?? "";
  const handle = handleParam ? `@${handleParam.replace(/^@+/, "").toLowerCase()}` : "";

  const contact = contacts.find((c) => c.id === to);
  const address = contact?.address ?? (isAddress(to) ? to : "");
  const displayHandle = handle || contact?.handle || "";
  const name = contact?.name ?? (displayHandle || (address ? shortAddress(address) : ""));

  // Confirmation of Payee, lite: re-resolve the handle at confirmation time —
  // whether it came from the URL or from a saved contact. If the name now points
  // somewhere else on chain, stop: paying the address resolved minutes ago (or
  // saved months ago) is how funds vanish.
  const contactHandleName = contact?.handle?.replace(/^@+/, "") ?? "";
  const lookup = useHandleLookup(handleParam || contactHandleName);
  const handleChanged =
    lookup.state === "found" &&
    lookup.source === "chain" &&
    Boolean(address) &&
    lookup.address!.toLowerCase() !== address.toLowerCase();

  const [whole, cents] = money(Number.isFinite(amount) ? amount : 0).split(".");

  if (!address || !Number.isFinite(amount) || amount <= 0 || amount > (balances.main ?? 0)) {
    return (
      <div className="pay-card" style={{ maxWidth: 456, width: "100%" }}>
        <h2 style={{ fontSize: 20, fontWeight: 600 }}>This payment can&apos;t be reviewed</h2>
        <p className="pay-sub" style={{ marginTop: 6 }}>
          {!connected
            ? "Connect your wallet first — payments are sent from your live balance, never a demo one."
            : "The amount or recipient is missing, or the balance changed."}
        </p>
        {!connected ? (
          <div style={{ marginTop: 16 }}>
            <ConnectWalletButton wide label="Connect wallet to send" />
          </div>
        ) : (
          <Link href="/send" className="pay-btn blue wide" style={{ marginTop: 16 }}>
            Start again
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className="pay-confirm">
      <div className="pay-confirm-top">
        <span>Confirm payment</span>
        <button type="button" className="pay-x" aria-label="Cancel payment" onClick={() => router.back()}>
          <CloseIcon size={17} />
        </button>
      </div>

      <div className="pay-who">
        <Avatar contact={contact} name={name} hue={contact?.hue ?? 218} />
        <div className="to">
          To <b>{displayHandle || name}</b>
        </div>
      </div>

      <div className="pay-amount">
        {whole}
        <span className="cents">.{cents}</span>
        <span className="tick">tUSD8</span>
      </div>
      {note && <p className="pay-note">{note}</p>}

      <div className="pay-rows">
        <div className="r">
          <span>Address</span>
          <b className="pay-addr">{shortAddress(address)}</b>
        </div>
        {displayHandle && (
          <div className="r">
            <span>Handle</span>
            <b>{displayHandle}</b>
          </div>
        )}
        <div className="r">
          <span>From</span>
          <b>Main</b>
        </div>
        <div className="r">
          <span>Fee</span>
          <b>{live ? "Network gas (tQDAY)" : "Free"}</b>
        </div>
        <div className="r">
          <span>Arrives</span>
          <b>{live ? "Once included in a block" : "Instant"}</b>
        </div>
      </div>

      {handleChanged && (
        <p style={{ marginTop: 14, fontSize: 13, color: "var(--pay-down)" }} role="alert">
          {displayHandle} now resolves to {shortAddress(lookup.address ?? "")}, not {shortAddress(address)}. Start
          again from the recipient screen to confirm who owns this handle now.
        </p>
      )}

      <div className="pay-tray">
        <SlideToConfirm
          label="Swipe to send"
          releaseLabel="Release to send"
          doneLabel="Sent"
          disabled={sending || handleChanged}
          onConfirm={async () => {
            setSending(true);
            setError(null);
            try {
              const contactId = contact?.id ?? addContact(address, handleParam);
              const result = await send({ contactId, address, amount, note });

              const next = new URLSearchParams({ id: result.id, to: contactId, amount: amount.toFixed(2) });
              if (result.hash) next.set("hash", result.hash);
              if (note.trim()) next.set("note", note.trim());
              if (handleParam) next.set("handle", handleParam);
              if (!contact) next.set("addr", address);
              router.push(`/send/done?${next.toString()}`);
            } catch (err) {
              setError(explain(err));
              throw err;
            } finally {
              setSending(false);
            }
          }}
        />
        {error ? (
          <p style={{ marginTop: 10, textAlign: "center", fontSize: 12.5, color: "var(--pay-down)" }} role="alert">
            {error}
          </p>
        ) : (
          <p
            style={{
              marginTop: 10,
              textAlign: "center",
              fontSize: 12,
              color: "rgb(223 228 255 / 0.48)",
            }}
          >
            Drag the arrow, or press and hold Enter.
          </p>
        )}
      </div>
    </div>
  );
}

export default function ReviewPage() {
  return (
    <Suspense
      fallback={
        <div className="pay-confirm" aria-hidden="true">
          <div className="pay-confirm-top">
            <span>Confirm payment</span>
          </div>
        </div>
      }
    >
      <ReviewScreen />
    </Suspense>
  );
}
