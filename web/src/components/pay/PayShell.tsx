"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useAccount } from "wagmi";
import { useNetwork } from "@/lib/network";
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
  const { net, select } = useNetwork();
  const pathname = usePathname();
  const { chainId, isConnected } = useAccount();
  const wrongNetwork = isConnected && chainId !== net.chain.id;

  const active = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  // Committing a payment is a full-screen moment: no chrome until it is done.
  const focus = pathname.startsWith("/send/review") || pathname.startsWith("/send/done");

  if (focus) {
    return (
      <div className="pay" data-theme={theme}>
        <div className="pay-focus">{children}</div>
      </div>
    );
  }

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
              {net.label} · {net.chain.id}
            </span>
            <span>tUSD8 · live when a wallet is connected</span>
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
              <span className="pay-net" title="Stellar mainnet">
                <span className="dot" aria-hidden="true" />
                Main
              </span>
              <ConnectWalletButton small label="Sign in" />
            </div>
          </header>

          {wrongNetwork && (
            <div className="pay-wrongnet" role="alert">
              <span>
                Your wallet is on another network. This app is set to <strong style={{ color: "var(--pay-ink)" }}>{net.label} ({net.chain.id})</strong> —
                balances stay hidden until your wallet switches.
              </span>
              <button type="button" onClick={() => select(net.key)}>
                Switch network
              </button>
            </div>
          )}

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
