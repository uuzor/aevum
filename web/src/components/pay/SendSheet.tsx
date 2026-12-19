"use client";

import { useRouter } from "next/navigation";
import { Sheet } from "./Sheet";

/**
 * Both branches move money out, so the choice is the rail, not the verb: an
 * on-chain transfer settles to a Stellar address in seconds, a bank payout needs
 * a verified identity and arrives in local currency.
 */
export function SendSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();

  const go = (href: string) => {
    onClose();
    router.push(href);
  };

  return (
    <Sheet open={open} onClose={onClose} title="Send" sub="Choose where the money goes.">
      <button type="button" className="pay-btn blue wide" onClick={() => go("/send")}>
        To a Stellar address
      </button>

      <button type="button" className="pay-btn dark wide" onClick={() => go("/bank")} style={{ marginTop: 10 }}>
        To a bank account
      </button>

      <p className="pay-flow-note" style={{ marginTop: 14 }}>
        A Stellar address settles in seconds. A bank payout goes through Gaian and needs a verified identity first —
        it arrives as local currency, not USDC.
      </p>
    </Sheet>
  );
}
