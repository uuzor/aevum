# Agent notes

## Stack
- API: TypeScript/Fastify/Postgres, Node 22+, run with `npm run dev` (port 3001, `PORT` to override).
- Frontend: `web/` (Next.js 16 + Turbopack), `npm run dev` inside `web/`.
- Stellar: testnet, USDC issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.

## Two package managers, one repo
`web/node_modules` is a **pnpm** tree; the root `node_modules` is **npm**. npm installs
`@stellar/stellar-sdk` at the root, which Turbopack cannot see from `web/`. `web/next.config.ts`
sets `turbopack.root` to the repo root for exactly that reason. Do not remove it.

## Conventions that bite
- Money is `bigint` stroops. `formatAmount` groups thousands (display only); `toDecimalString`
  is the machine form. An XDR amount must never be the grouped string.
- `process.env.NEXT_PUBLIC_*` must be written literally. `process.env[name]` is not inlined by
  Next and silently falls back to the default in the browser.
- `/auth/verify` checks **SEP-53** signatures (`sha256("Stellar Signed Message:\n" + msg)`).
  A wallet that signs raw bytes cannot authenticate.
- Next 16 dev needs `allowedDevOrigins` for the runtime proxy host, or nothing hydrates.

## Verification habits
`npx tsc --noEmit` in `web/`; `npm run ramp:smoke` and `npm run db:smoke` at the root.
Live proofs are expected: testnet Horizon reads, real ledger numbers, not mocks.
