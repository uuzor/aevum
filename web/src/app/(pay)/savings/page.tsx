import { redirect } from "next/navigation";

/**
 * Savings became Earn when the tab started pointing at the on-chain vault.
 * Old links and bookmarks still work.
 */
export default function SavingsRedirect() {
  redirect("/earn");
}
