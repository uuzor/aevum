import type { Metadata } from "next";
import type { ReactNode } from "react";
import "../pay.css";

export const metadata: Metadata = { title: "Send to bank" };

/** A payout is one task, not a place in the app: no sidebar, no tab bar. */
export default function BankLayout({ children }: { children: ReactNode }) {
  return <div className="pay">{children}</div>;
}
