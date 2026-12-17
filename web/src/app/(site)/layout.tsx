import type { ReactNode } from "react";
import { Header } from "@/components/Header";

/** The developer site: setup, checkout demo, event log, receipts and docs. */
export default function SiteLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <Header />
      {children}
    </>
  );
}
