
/**
 * Contract surface of `contracts/src/AevumNames.sol`.
 * Handles are ERC-721s; `resolve` is one storage read.
 */
export const namesAbi = [
  { type: "function", name: "resolve", stateMutability: "view", inputs: [{ name: "name", type: "string" }], outputs: [{ type: "address" }] },
  { type: "function", name: "reverse", stateMutability: "view", inputs: [{ name: "owner", type: "address" }], outputs: [{ type: "string" }] },
  { type: "function", name: "claim", stateMutability: "nonpayable", inputs: [{ name: "name", type: "string" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "release", stateMutability: "nonpayable", inputs: [{ name: "name", type: "string" }], outputs: [] },
  { type: "function", name: "setPrimary", stateMutability: "nonpayable", inputs: [{ name: "name", type: "string" }], outputs: [] },
  { type: "function", name: "isValidName", stateMutability: "pure", inputs: [{ name: "name", type: "string" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "isReserved", stateMutability: "view", inputs: [{ name: "name", type: "string" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "idOf", stateMutability: "pure", inputs: [{ name: "name", type: "string" }], outputs: [{ type: "uint256" }] },
] as const;

/** `@Ada` and `ada` are the same handle. */
export function normalizeHandle(raw: string) {
  return raw.trim().toLowerCase().replace(/^@+/, "");
}

/** Mirrors AevumNames.isValidName: 3–20 chars, a-z/0-9/hyphen, no leading/trailing/doubled hyphen. */
export function isHandleName(raw: string) {
  const name = normalizeHandle(raw);
  if (name.length < 3 || name.length > 20) return false;
  if (!/^[a-z0-9-]+$/.test(name)) return false;
  if (name.startsWith("-") || name.endsWith("-") || name.includes("--")) return false;
  return true;
}

/**
 * No demo-handle fallback: an unclaimed name must never resolve to an invented
 * address. If the registry is not configured, handles simply do not resolve —
 * paste a 0x address instead. (This keeps a connected wallet from ever sending
 * real tUSD8 to a made-up contact.)
 */
