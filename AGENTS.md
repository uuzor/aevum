# Agent notes

## Stack
- API: TypeScript/Fastify/Postgres, Node 22+, run with `npm run dev` (port 3001, `PORT` to override).
- Frontend: `web/` (Next.js 16 + Turbopack), `npm run dev` inside `web/`.
- Stellar: testnet, USDC issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.

## Two package managers, one repo
`web/node_modules` is a **pnpm** tree; the root `node_modules` is **npm**. Browser packages
(`@stellar/stellar-sdk`, `@cavos/kit`) are installed at the root with npm, which Turbopack cannot
see from `web/` unless `web/next.config.ts` sets `turbopack.root` to the repo root. It does. Do not
remove it, and do not try `pnpm add` in `web/`: the tree was built by a different pnpm major and
pnpm refuses to relink it.

## Conventions that bite
- Money is `bigint` stroops. `formatAmount` groups thousands (display only); `toDecimalString`
  is the machine form. An XDR amount must never be the grouped string.
- `process.env.NEXT_PUBLIC_*` must be written literally. `process.env[name]` is not inlined by
  Next and silently falls back to the default in the browser.
- The Cavos app id is `e1f5ce79-be89-4fe9-ae54-c29bdaf2bcc2` (dashboard name "Aevumdrops"), set in
  `web/.env.local` as `NEXT_PUBLIC_CAVOS_APP_ID`. `CavosProvider` is mounted in
  `web/src/app/providers.tsx`; `useCavosAdapter()` turns the provider's wallet into a `WalletAdapter`.
  Email sign-in is `openModal()`, not `login()` — `login()` only takes OAuth providers.
- `/auth/verify` accepts two schemes. Classic wallets: **SEP-53**
  (`sha256("Stellar Signed Message:\n" + msg)`), signed by the account key. Cavos: `scheme: "cavos"`,
  payload `"Cavos Signed Message:\n<byte len>\n" + msg`, signed by a **control key** that must carry
  weight on the account. A wallet that signs raw bytes authenticates under neither.
- Next 16 dev needs `allowedDevOrigins` for the runtime proxy host, or nothing hydrates.

## Verification habits
`npx tsc --noEmit` in `web/`; `npm run ramp:smoke` and `npm run db:smoke` at the root.
Live proofs are expected: testnet Horizon reads, real ledger numbers, not mocks.
