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
- Home is the sign-in surface: `ConnectPrompt` renders the Cavos card and `useCavosSession`
  establishes the API session once per address (a module-level promise, not a ref, so StrictMode
  does not double-sign). `ConnectWalletButton` is Cavos everywhere, including the site header.
- Two browser-only traps, both fixed and easy to reintroduce: `fetch` must stay bound
  (`globalThis.fetch.bind(globalThis)`) or it throws "Illegal invocation", and the API only answers
  CORS for origins in `CORS_ORIGINS` — the web host is not `AUTH_DOMAIN`.
- `socialRecovery` and `deviceApproval` in the Cavos config are enclave features that must be
  switched on per environment in the Cavos dashboard first. With them off, requesting them fails
  sign-in with `403 social_recovery_disabled` from `/api/recovery/social/sessions`, before a wallet
  exists. Do not copy those flags from the docs example without enabling them in the dashboard.
- The Stellar network is chosen at runtime and lives in `web/src/aevum/network.ts` only: no other
  module may read `env.horizonUrl`, `env.networkPassphrase` or `env.cavos.network`. Use
  `networkConfig()` in code and `useStellarNetwork()` in components. The choice persists in
  localStorage (`aevum.stellar-network`) and a stored value that is not `enabled` is ignored.
- Every chain cache key carries the network (`queryKeys.*` do it internally). One Stellar address
  exists on both chains, so a key without the network lets a testnet balance answer a mainnet query.
- Mainnet is `enabled: false`: reads would work, but the API has no network column, so its rows
  cannot be told apart from testnet's. Enable it only after the backend is network-scoped, and bind
  the network into the auth challenge at the same time — the signed message names no chain today.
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
