import type { AssetRef } from "@/aevum/stellar/account";
import { identify } from "@/aevum/stellar/catalog";

const STELLAR_PATHS = [
  "M203,26.16l-28.46,14.5-137.43,70a82.49,82.49,0,0,1-.7-10.69A81.87,81.87,0,0,1,158.2,28.6l16.29-8.3,2.43-1.24A100,100,0,0,0,18.18,100q0,3.82.29,7.61a18.19,18.19,0,0,1-9.88,17.58L0,129.57V150l25.29-12.89,0,0,8.19-4.18,8.07-4.11v0L186.43,55l16.28-8.29,33.65-17.15V9.14Z",
  "M236.36,50,49.78,145,33.5,153.31,0,170.38v20.41l33.27-16.95,28.46-14.5L199.3,89.24A83.45,83.45,0,0,1,200,100,81.87,81.87,0,0,1,78.09,171.36l-1,.53-17.66,9A100,100,0,0,0,218.18,100c0-2.57-.1-5.14-.29-7.68a18.2,18.2,0,0,1,9.87-17.58l8.6-4.38Z",
];

function StellarMark() {
  return (
    <svg viewBox="0 0 236.36 200" role="img" aria-label="Stellar">
      {STELLAR_PATHS.map((d) => (
        <path key={d.slice(0, 12)} d={d} fill="currentColor" />
      ))}
    </svg>
  );
}

function hueOf(seed: string): number {
  let sum = 0;
  for (const char of seed) sum += char.charCodeAt(0);
  return sum % 360;
}

/**
 * The issuer's own mark when the catalog has one, the Stellar mark for XLM, and
 * a letter otherwise — never a logo borrowed from the asset a code imitates.
 */
export function TokenLogo({ asset, size = 42 }: { asset: AssetRef | null; size?: number }) {
  const identity = identify(asset);
  if (identity.kind === "native") {
    return (
      <span className="pay-av token xlm" style={{ width: size, height: size }} aria-hidden="true">
        <StellarMark />
      </span>
    );
  }
  if (identity.logo !== null) {
    return (
      <span className="pay-av token bare" style={{ width: size, height: size }} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- local files, 2–23 kB */}
        <img src={identity.logo} alt="" width={size} height={size} />
      </span>
    );
  }
  return (
    <span
      className="pay-av token"
      style={{ "--h": hueOf(asset?.issuer ?? asset?.code ?? "?"), width: size, height: size } as React.CSSProperties}
      aria-hidden="true"
    >
      {(asset?.code ?? "?").slice(0, 1)}
    </span>
  );
}
