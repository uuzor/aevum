"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { AccountMenu } from "./AccountMenu";
import { StellarNetworkSwitch } from "./StellarNetworkSwitch";
import {
  ActivityIcon,
  HomeIcon,
  KeyIcon,
  SavingsIcon,
  ScanIcon,
  SettingsIcon,
  SwapIcon,
} from "./icons";
import { ScanSheet } from "./ScanSheet";
import { ThemeToggle } from "./ThemeToggle";

type IconType = (props: { size?: number }) => ReactNode;

const nav: { href: string; label: string; icon: IconType; exact?: boolean }[] = [
  { href: "/", label: "Home", icon: HomeIcon, exact: true },
  { href: "/swap", label: "Swap", icon: SwapIcon },
  { href: "/activity", label: "Activity", icon: ActivityIcon },
  { href: "/agents", label: "Agents", icon: KeyIcon },
  { href: "/savings", label: "Savings", icon: SavingsIcon },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];

export function PayShell({ children }: { children: ReactNode }) {
  const net = networkConfig(useStellarNetwork());
  const pathname = usePathname();
  const router = useRouter();
  const [scanning, setScanning] = useState(false);

  const active = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  return (
    <div className="pay">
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
              {/* Scan is one tap from anywhere, because paying a merchant is
                  the thing people open this app to do. */}
              <button
                type="button"
                className="pay-ib sm"
                aria-label="Scan to pay"
                title="Scan to pay"
                onClick={() => setScanning(true)}
              >
                <ScanIcon size={18} />
              </button>
              <StellarNetworkSwitch />
              <ThemeToggle />
              <AccountMenu />
            </div>
          </header>

          <div className="pay-body">{children}</div>
        </div>
      </div>

      <ScanSheet
        open={scanning}
        onClose={() => setScanning(false)}
        onDetected={(route) => {
          if (route.href !== null) router.push(route.href);
        }}
      />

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
