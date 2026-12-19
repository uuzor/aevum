import type { Metadata } from "next";
import type { ReactNode } from "react";
import "../pay.css";

export const metadata: Metadata = { title: "Receive" };

/** One address to scan or copy: nothing else on the screen. */
export default function ReceiveLayout({ children }: { children: ReactNode }) {
  return <div className="pay">{children}</div>;
}
