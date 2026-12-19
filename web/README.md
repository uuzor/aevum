# Aether Rails — frontend

Next.js 16 app, imported from [AevumPay](https://github.com/uuzor/AevumPay) at commit
`52473a66d327f915c5ea4ffeeab512a36c595935` (MIT, see [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md)).

## Run it

```bash
cp .env.example .env.local   # fill in the addresses printed by your contract deploys
pnpm install
pnpm dev                     # http://localhost:3000
```

`pnpm typecheck` and `pnpm build` both pass on this copy.

## Why `packages/aevum` is here

The app imports `@aevum-kit/aevum` in 18 files — chain config, contract ABIs, log helpers. Upstream
that package lives at the repository root in a pnpm workspace. It is vendored under
`packages/aevum` and `pnpm-workspace.yaml` is scoped to this directory so the frontend builds on its
own, without dragging the upstream monorepo along. `next.config.ts` already lists it in
`transpilePackages` because it ships TypeScript source.

If you update from upstream, take `web/` and `packages/aevum/` together — taking only one breaks
the build.

## What this app is, and what it is not

It is a **QDay Aevum (EVM) payments app**: wagmi + viem + RainbowKit, contract calls against
Aevum testnet (chain 44005), x402 invoices through `@qday/sdk`, and a gasless relayer route.

It is **not** wired to the Aether Rails API in this repository. The backend signs users in with a
Stellar key and ramps fiat to USDC on Stellar; this UI connects an EVM wallet and talks to contracts
on Aevum. Bridging the two means replacing the wallet layer and the data source, not just the
endpoints:

| This UI | Aether Rails backend |
| - | - |
| EVM wallet via wagmi (`src/lib/wagmi.ts`, `providers.tsx`) | Stellar signature sign-in (`POST /auth/nonce` → `/auth/verify`) |
| Contract reads/writes on chain 44005 | REST calls to `/ramp/*`, `/wallets/*` |
| `@qday/sdk` invoices, `src/app/api/relay` gasless relayer | Gaian quote → order → sign → verify |
| `NEXT_PUBLIC_*` contract addresses | `NEXT_PUBLIC_API_URL` |

Treat the screens and components as the design system to port: the pay shell, send/receive flows,
activity list, and the settings surfaces are the reusable part.

## Layout

```
src/app/(pay)/      the app: send, request, activity, add, market, savings, agents, settings
src/app/(site)/     checkout, receipts, docs, setup
src/app/api/        invoices (x402) and the gasless relay route
src/components/pay/ pay shell and sheets
src/lib/            wagmi config, network switcher, session store, formatting
packages/aevum/     vendored chain config, ABIs and helpers
```
