"use client";

import { useId } from "react";

/**
 * A net-flow sparkline. Values are tUSD8 deltas; the line is drawn around zero,
 * so a week of spending reads as money going out, not as a price falling.
 */
export function Sparkline({ values, height = 76 }: { values: number[]; height?: number }) {
  const id = useId().replace(/:/g, "");
  const width = 320;
  const pad = 8;
  const min = Math.min(...values, 0);
  const max = Math.max(...values, 0);
  const span = max - min || 1;
  const x = (i: number) => pad + (i * (width - pad * 2)) / Math.max(1, values.length - 1);
  const y = (v: number) => pad + (1 - (v - min) / span) * (height - pad * 2);

  const points = values.map((v, i) => [x(i), y(v)] as const);
  const line = points
    .map(([px, py], i) => {
      if (i === 0) return `M ${px} ${py}`;
      const [prevX, prevY] = points[i - 1];
      const midX = (prevX + px) / 2;
      return `C ${midX} ${prevY}, ${midX} ${py}, ${px} ${py}`;
    })
    .join(" ");
  const area = `${line} L ${x(values.length - 1)} ${height - pad} L ${x(0)} ${height - pad} Z`;
  const zeroY = y(0);

  return (
    <svg className="pay-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`fill-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--pay-accent)" stopOpacity="0.35" />
          <stop offset="100%" stopColor="var(--pay-accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <line x1={pad} x2={width - pad} y1={zeroY} y2={zeroY} stroke="var(--pay-line)" strokeDasharray="3 5" />
      <path d={area} fill={`url(#fill-${id})`} />
      <path d={line} fill="none" stroke="var(--pay-accent)" strokeWidth="2.5" strokeLinecap="round" />
      {points.length > 0 && (
        <circle cx={points[points.length - 1][0]} cy={points[points.length - 1][1]} r="4" fill="var(--pay-accent)" stroke="var(--pay-surface)" strokeWidth="2" />
      )}
    </svg>
  );
}
