# Aevum Pay — frontend

Next.js 16 App Router app, imported from [AevumPay](https://github.com/uuzor/AevumPay) at commit
`52473a66d327f915c5ea4ffeeab512a36c595935` (MIT, see [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md)).

## Run it

```bash
cp .env.example .env.local   # NEXT_PUBLIC_* values: API url, Horizon, USDC issuer, Cavos app id
pnpm install
pnpm dev                     # http://localhost:3000
```

`pnpm typecheck` and `pnpm build` both pass on this copy. The API must be running (`npm run dev` at
the repository root) or every read fails at the first fetch.

## What this app is

A Stellar-only payments app. There is no wallet-connect modal and no chain switcher: the wallet is
Cavos embedded (or a classic Stellar signer), the network is a module-level choice in
`src/aevum/network.ts`, and every balance and payment is read from Horizon or Soroban RPC directly.

`src/aevum/` is the client layer and the only place that talks to the chain:

| Path | What lives there |
| - | - |
| `api/` | the HTTP client for our Fastify API: types, endpoints, error mapping |
| `queries/` | React Query hooks and the key factory (every key carries the network) |
| `stellar/` | Horizon and Soroban access, route quoting, transaction building |
| `cards/` | the smart-account kit factory for agent cards |
| `network.ts` | the one place that resolves the selected network |

Page routes are under `src/app`, with the signed-in screens in the `(pay)` group and their shared
shell (`PayShell`, `pay.css`) alongside them.

## Layout notes

`node_modules` here is a **pnpm** tree while the repository root is npm, and Turbopack only resolves
packages above `web/` because `next.config.ts` sets `turbopack.root` to the repo root. Do not remove
it, and do not run `npm install` in this directory: it would write a second lockfile for a pnpm tree.

See the repository [README](../README.md) for the product, the API and what is proven, and
[AGENTS.md](../AGENTS.md) for the conventions that bite.
