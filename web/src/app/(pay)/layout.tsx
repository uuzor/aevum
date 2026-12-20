import type { ReactNode } from "react";
import { PayShell } from "@/components/pay/PayShell";
import "../pay.css";

/** Aevum Pay: the consumer payment app. */
export default function PayLayout({ children }: { children: ReactNode }) {
  return <PayShell>{children}</PayShell>;
}
