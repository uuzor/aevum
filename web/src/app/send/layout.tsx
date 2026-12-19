import type { Metadata } from "next";
import type { ReactNode } from "react";
import "../pay.css";

export const metadata: Metadata = { title: "Send" };

/** One transfer, start to finish: no sidebar to wander off into mid-signature. */
export default function SendLayout({ children }: { children: ReactNode }) {
  return <div className="pay">{children}</div>;
}
