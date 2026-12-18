"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { ConnectWalletButton } from "./ConnectWalletButton";
import { StellarNetworkSwitch } from "./StellarNetworkSwitch";
import { usePay } from "@/lib/pay/store";
import { ActivityIcon, HomeIcon, KeyIcon, SavingsIcon, SettingsIcon } from "./icons";

type IconType = (props: { size?: number }) => ReactNode;

const nav: { href: string; label: string; icon: IconType; exact?: boolean }[] = [
  { href: "/", label: "Home", icon: HomeIcon, exact: true },
  { href: "/activity", label: "Activity", icon: ActivityIcon },
  { href: "/agents", label: "Agents", icon: KeyIcon },
  { href: "/savings", label: "Savings", icon: SavingsIcon },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];

export function PayShell({ children }: { children: ReactNode }) {
  const { theme } = usePay();
  const net = networkConfig(useStellarNetwork());
  const pathname = usePathname();

  const active = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <div className="pay" data-theme={theme}>
      <a className="skip-link" href="#pay-main">
        Skip to content
      </a>

      <div className="pay-shell">
        <aside className="pay-rail">
          <Link href="/" className="pay-brand desktop">
            <span className="pay-brand-mark" aria-hidden="true" />
            <span>Aevum Pay</span>
          </Link>

          <nav className="rail-nav" aria-label="Primary">
            {nav.map(({ href, label, icon: Icon, exact }) => (
              <Link key={href} href={href} aria-current={active(href, exact) ? "page" : undefined}>
                <Icon size={19} />
                {label}
              </Link>
            ))}
            <Link href="/add">
              <span className="pay-ib" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </span>
              Add money
            </Link>
          </nav>

          <div className="rail-foot">
            <span>
              {net.label} · {net.usdc.code}
            </span>
            <span>Balances read live from Horizon once you sign in</span>
            <Link href="/docs" style={{ textDecoration: "underline", textUnderlineOffset: 3 }}>
              Developer docs
            </Link>
          </div>
        </aside>

        <div className="pay-main" id="pay-main">
          <header className="pay-top">
            <Link href="/" className="pay-brand">
              <span className="pay-brand-mark" aria-hidden="true" />
              <span>Aevum Pay</span>
            </Link>
            <div className="pay-top-end">
              <StellarNetworkSwitch />
              <ConnectWalletButton small label="Sign in" />
            </div>
          </header>

          <div className="pay-body">{children}</div>
        </div>
      </div>

      <nav className="pay-tabs" aria-label="Primary">
        {nav.map(({ href, label, icon: Icon, exact }) => (
          <Link key={href} href={href} aria-current={active(href, exact) ? "page" : undefined}>
            <Icon size={21} />
            {label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
