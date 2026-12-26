"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { networkConfig, useStellarNetwork } from "@/aevum/network";
import { AccountMenu } from "./AccountMenu";
import { StellarNetworkSwitch } from "./StellarNetworkSwitch";
import {
  ActivityIcon,
  HomeIcon,
  ScanIcon,
  SettingsIcon,
  SwapIcon,
  TrendIcon,
  UsersIcon,
} from "./icons";
import { ScanSheet } from "./ScanSheet";
import { Sheet } from "./Sheet";
import { ThemeToggle } from "./ThemeToggle";

type IconType = (props: { size?: number }) => ReactNode;

/** A card: the prepaid account an agent spends from. */
function CardIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x="2.5" y="5" width="19" height="14" rx="3.5" stroke="currentColor" strokeWidth="1.6" />
      <path d="M2.5 10h19" stroke="currentColor" strokeWidth="1.6" />
      <path d="M6 15h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** Three dots: everything the bar does not carry. */
function MoreIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="5.5" cy="12" r="1.7" fill="currentColor" />
      <circle cx="12" cy="12" r="1.7" fill="currentColor" />
      <circle cx="18.5" cy="12" r="1.7" fill="currentColor" />
    </svg>
  );
}

const nav: { href: string; label: string; icon: IconType; exact?: boolean }[] = [
  { href: "/", label: "Home", icon: HomeIcon, exact: true },
  { href: "/family", label: "Family", icon: UsersIcon },
  { href: "/swap", label: "Swap", icon: SwapIcon },
  { href: "/cards", label: "Cards", icon: CardIcon },
  { href: "/activity", label: "Activity", icon: ActivityIcon },
  { href: "/earn", label: "Earn", icon: TrendIcon },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];

/**
 * The phone bar carries three destinations plus "More". Seven equal tabs asked a
 * thumb to hit 46px targets and left no room for the labels; three do not.
 */
const tabs = nav.filter(({ href }) => href === "/" || href === "/cards" || href === "/activity");
const overflow = nav.filter((item) => !tabs.includes(item));

export function PayShell({ children }: { children: ReactNode }) {
  const net = networkConfig(useStellarNetwork());
  const pathname = usePathname();
  const router = useRouter();
  const [scanning, setScanning] = useState(false);
  const [more, setMore] = useState(false);

  const active = (href: string, exact?: boolean) =>
    exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);

  const inOverflow = overflow.some(({ href, exact }) => active(href, exact));

  // The shell survives navigation, so the sheet has to close itself.
  useEffect(() => setMore(false), [pathname]);

  return (
    <div className="pay">
      <a className="skip-link" href="#pay-main">
        Skip to content
      </a>

      <div className="pay-shell">
        <aside className="pay-rail">
          <Link href="/" className="pay-brand desktop">
            <span className="pay-brand-mark" aria-hidden="true" />
            <span className="pay-brand-word">Aevum Pay</span>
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
          </div>
        </aside>

        <div className="pay-main" id="pay-main">
          <header className="pay-top">
            <Link href="/" className="pay-brand">
              <span className="pay-brand-mark" aria-hidden="true" />
              <span className="pay-brand-word">Aevum Pay</span>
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
        {tabs.map(({ href, label, icon: Icon, exact }) => (
          <Link key={href} href={href} aria-current={active(href, exact) ? "page" : undefined}>
            <Icon size={21} />
            {label}
          </Link>
        ))}
        <button
          type="button"
          className="pay-tab-more"
          aria-expanded={more}
          aria-haspopup="dialog"
          data-active={inOverflow}
          onClick={() => setMore(true)}
        >
          <MoreIcon size={21} />
          More
        </button>
      </nav>

      <Sheet
        open={more}
        onClose={() => setMore(false)}
        title="More"
        sub="Everything else, one level down."
      >
        <nav className="pay-more-list" aria-label="More destinations">
          {overflow.map(({ href, label, icon: Icon, exact }) => (
            <Link key={href} href={href} aria-current={active(href, exact) ? "page" : undefined}>
              <Icon size={20} />
              <span>{label}</span>
            </Link>
          ))}
        </nav>
      </Sheet>
    </div>
  );
}
