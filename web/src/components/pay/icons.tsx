import type { ReactNode, SVGProps } from "react";

const base = {
  width: 20,
  height: 20,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

const icon = (path: ReactNode) =>
  function Icon({ size = 20, ...rest }: IconProps) {
    return (
      <svg {...base} width={size} height={size} {...rest}>
        {path}
      </svg>
    );
  };

export const HomeIcon = icon(
  <>
    <path d="M3.5 10.4 12 3.5l8.5 6.9" />
    <path d="M5.5 9.5V20h13V9.5" />
    <path d="M9.6 20v-5.2h4.8V20" />
  </>,
);

export const ActivityIcon = icon(
  <>
    <path d="M4 7h16" />
    <path d="M4 12h16" />
    <path d="M4 17h10" />
  </>,
);

export const SavingsIcon = icon(
  <>
    <path d="M12 3.2 20 6v6.1c0 4.2-3.2 7-8 8.7-4.8-1.7-8-4.5-8-8.7V6l8-2.8Z" />
    <path d="M8.7 12.2 11 14.5l4.4-4.6" />
  </>,
);

export const SettingsIcon = icon(
  <>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.1 1.7 1.7 0 0 0-.34-1.88l-.06-.06A2 2 0 1 1 7.07 4.1l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z" />
  </>,
);

export const PlusIcon = icon(
  <>
    <path d="M12 5v14" />
    <path d="M5 12h14" />
  </>,
);

export const ChevronDown = icon(<path d="m6 9 6 6 6-6" />);
export const ChevronRight = icon(<path d="m9 6 6 6-6 6" />);
export const ArrowLeft = icon(
  <>
    <path d="M19 12H5" />
    <path d="m11 6-6 6 6 6" />
  </>,
);
export const ArrowRight = icon(
  <>
    <path d="M5 12h14" />
    <path d="m13 6 6 6-6 6" />
  </>,
);
export const ArrowUpRight = icon(
  <>
    <path d="M7 17 17 7" />
    <path d="M8 7h9v9" />
  </>,
);
export const ArrowDownLeft = icon(
  <>
    <path d="M17 7 7 17" />
    <path d="M16 17H7V8" />
  </>,
);
export const SwapIcon = icon(
  <>
    <path d="M7 4v13" />
    <path d="m3.5 13.5 3.5 4 3.5-4" />
    <path d="M17 20V7" />
    <path d="m13.5 10.5 3.5-4 3.5 4" />
  </>,
);
export const CheckIcon = icon(<path d="m5 12.5 4.5 4.5L19 7" />);
export const CloseIcon = icon(<path d="M7 7l10 10M17 7 7 17" />);
export const SearchIcon = icon(
  <>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4.5 4.5" />
  </>,
);
export const CopyIcon = icon(
  <>
    <rect x="9" y="9" width="11" height="11" rx="2.5" />
    <path d="M15 9V6.5A2.5 2.5 0 0 0 12.5 4H6.5A2.5 2.5 0 0 0 4 6.5v6A2.5 2.5 0 0 0 6.5 15H9" />
  </>,
);
export const TrendIcon = icon(
  <>
    <path d="M4 16.5 9.2 11l3.6 3.2L20 7" />
    <path d="M15.6 7H20v4.4" />
  </>,
);
export const ReceiveIcon = icon(
  <>
    <path d="M12 4v11" />
    <path d="m7.5 10.5 4.5 4.5 4.5-4.5" />
    <path d="M4.5 20h15" />
  </>,
);
export const WalletIcon = icon(
  <>
    <path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6.5A2.5 2.5 0 0 1 4 17.5v-10Z" />
    <path d="M4 8h13" />
    <path d="M16.5 13.5h.01" />
  </>,
);
export const KeyIcon = icon(
  <>
    <circle cx="8" cy="15.5" r="3.5" />
    <path d="m10.5 13 7-7" />
    <path d="m15 8.5 2 2" />
    <path d="m17.5 6 2 2" />
  </>,
);
export const ScanIcon = icon(
  <>
    <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
    <path d="M4 12h16" />
  </>,
);

export const TrashIcon = icon(
  <>
    <path d="M4 7h16M10 11v6M14 11v6" />
    <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
    <path d="M9 7V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2" />
  </>,
);

export const AlertIcon = icon(
  <>
    <path d="M12 4.5 21 20H3L12 4.5Z" />
    <path d="M12 10v4.5" />
    <path d="M12 17.5h.01" />
  </>,
);
export const InfoIcon = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5" />
    <path d="M12 8h.01" />
  </>,
);
export const SignOutIcon = icon(
  <>
    <path d="M9 21H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3" />
    <path d="m16 17 5-5-5-5" />
    <path d="M21 12H9" />
  </>,
);

export const LockIcon = icon(
  <>
    <rect x="4.5" y="10" width="15" height="10" rx="2.5" />
    <path d="M8 10V7.5a4 4 0 0 1 8 0V10" />
  </>,
);

export const SunIcon = icon(
  <>
    <circle cx="12" cy="12" r="4.2" />
    <path d="M12 2.6v2.2M12 19.2v2.2M4.4 4.4l1.6 1.6M18 18l1.6 1.6M2.6 12h2.2M19.2 12h2.2M4.4 19.6 6 18M18 6l1.6-1.6" />
  </>,
);

export const MoonIcon = icon(<path d="M20.4 14.3A8.6 8.6 0 0 1 9.7 3.6a8.6 8.6 0 1 0 10.7 10.7Z" />);

export const NetworkIcon = icon(
  <>
    <circle cx="12" cy="12" r="8.4" />
    <path d="M3.6 12h16.8" />
    <path d="M12 3.6c2.2 2.3 3.3 5.1 3.3 8.4s-1.1 6.1-3.3 8.4c-2.2-2.3-3.3-5.1-3.3-8.4S9.8 5.9 12 3.6Z" />
  </>,
);

export const UsersIcon = icon(
  <>
    <circle cx="9" cy="8.2" r="3.2" />
    <path d="M3.4 20c0-3.1 2.5-5.4 5.6-5.4s5.6 2.3 5.6 5.4" />
    <path d="M16.2 5.6a3 3 0 0 1 0 5.6" />
    <path d="M17.4 14.9c2 .7 3.2 2.4 3.2 5.1" />
  </>,
);

export const ShieldIcon = icon(
  <>
    <path d="M12 3.4 5.2 6v5.4c0 4.2 2.8 7.4 6.8 9.2 4-1.8 6.8-5 6.8-9.2V6L12 3.4Z" />
    <path d="m9.2 11.9 2 2 3.6-3.9" />
  </>,
);
