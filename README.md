# Aether Rails

Self-custodial, agent-native stablecoin payment and treasury rails for APAC enterprises, built
natively on Stellar.

Scan a VietQR, settle in USDC on Stellar, pay out to a local bank account — with the keys held by
the user, not by us. The pitch is in [IDEA.md](IDEA.md), the hackathon brief in [H.md](H.md), and
the full technical spec in [Backend.md](Backend.md) (§1–§18, kept in sync with the code).

This repository is the backend. A Next.js frontend lives in [`web/`](web/).

## What works today

Every route below is implemented and verified against the live vendor sandboxes.

Twenty-one routes, all under `/v1`. `:id` is always our own UUID, scoped to the caller.

| Area | Routes | Notes |
| - | - | - |
| Health | `GET /health` | `503` when the database is unreachable |
| Auth | `POST /auth/nonce`, `/auth/verify`, `/auth/refresh`, `/auth/logout`, `GET /me` | sign in by Stellar signature; no passwords |
| Profiles | `PUT /profiles/me`, `GET /profiles/:username` | usernames are reserved atomically; unclaimed reads `404` |
| Ramp identity | `POST /ramp/users`, `GET /ramp/users/:id`, `POST /ramp/users/:id/kyc-link`, `GET /ramp/users/:id/markets`, `POST /ramp/users/:id/wallet` | Gaian KYC, open corridors, linked addresses |
| Ramp orders | `POST /ramp/quote`, `POST /ramp/orders`, `POST /ramp/orders/:id/verify`, `GET /ramp/orders/:id` | quote → order → sign → verify → status |
| Wallets | `POST /wallets/provision`, `GET /wallets`, `POST /wallets/:id/withdraw`, `GET /wallets/:id/withdrawals/:withdrawalId` | Fystack MPC; withdrawals may sit in `PENDING_APPROVAL` |

`POST /wallets/provision`, `POST /wallets/:id/withdraw` and `POST /ramp/orders` require an
`Idempotency-Key`: replaying it returns the original record with `200`, reusing it with a different
body is `409 IDEMPOTENCY_KEY_REUSED`.

### The on-ramp, end to end

```
POST /ramp/users               create the Gaian identity for the caller's address
POST /ramp/users/:id/kyc-link  hosted Didit session
GET  /ramp/users/:id           poll until kycStatus is APPROVED
GET  /ramp/users/:id/markets   which corridors are open
POST /ramp/quote               { qrString, amount } -> USDC amount, rate, expiry
POST /ramp/orders              { quoteId } + Idempotency-Key -> unsigned XDR
   ...the browser signs the XDR...
POST /ramp/orders/:id/verify   { txHash } -> verified, refreshed status
GET  /ramp/orders/:id          status, with a cache window
```

Three vendor behaviours shape this flow, and each cost real time to discover:

- **Gaian has no webhook.** KYC approval is learned by polling, and the vendor's read lags its own
  write by ~2.5s, so status reads are cached rather than hammered.
- **An order cannot be built until the payer's account exists on chain.** Gaian reads the payer's
  sequence number from Horizon and answers a bare `500` when the account was never funded. The
  client has to activate the account first, and say why.
- **The first wallet linked to a Gaian user is primary for good.** Linking a second address works
  but never moves settlement, so `POST /ramp/users/:id/wallet` reports `settlementAddress` instead
  of implying otherwise.

## Quickstart

```bash
cp .env.example .env      # fill in Gaian, Fystack, Postgres and auth settings
npm install
npm run db:migrate
npm run dev               # http://localhost:3000
```

Requires Node 22+ (the code runs TypeScript directly via type stripping) and a Postgres database.

### Verification

Six smoke suites run against the real vendor sandboxes:

```bash
npm run auth:smoke            # sign-in, nonce replay, session lifetime
npm run profiles:smoke        # username claims and reservations
npm run wallets:smoke         # Fystack provisioning, withdrawals
npm run ramp:smoke            # KYC gate, quote, order, verify, wallet linking (28 checks)
npm run db:smoke              # migrations, idempotency, repositories
npm run smoke:integrations    # raw vendor connectivity and signing
npm run typecheck
```

`ramp:smoke` is the interesting one: it decodes the XDR the browser would sign and checks the payer,
destination, amount and memo field by field, because that is the transaction that moves money.

## Status and known gaps

Honest list, so nothing here is mistaken for finished work.

**Unproven end to end: the paid leg of an on-ramp.** Everything up to `awaiting_deposit` is verified
live — the quote, the order, the unsigned XDR, verification of a hash, status polling. What is *not*
proven is what happens after the user actually pays: `payment_received → completed`. The sandbox
payer account holds no USDC, so no deposit has ever been broadcast. Those transitions are handled
against the vendor's documented status values and have never observed a real one. Proving it needs a
funded testnet account with a USDC trustline and one real payment; until then, treat the settlement
path as unverified.

**Not built:**

- Off-ramp: USDC on Stellar out to a local bank account (`quoteDirect` plus a transfer). The only
  major product surface that does not exist yet.
- Sweeps, policy engines, and an approval flow for withdrawals that Fystack holds for review — the
  status is readable, but nothing here approves one.
- Vendor webhook ingestion. `provider_events` and its idempotent insert exist and are smoke-tested,
  but no route consumes them, because neither vendor pushes what this flow needs.
- CI, and any deployment artifact.
- Any frontend wiring. `web/` is the imported AevumPay UI: it builds, but it connects an EVM
  wallet and talks to contracts, not to this API. See [`web/README.md`](web/README.md) for the
  mapping between the two and what has to be replaced.

**Constraints worth knowing before a demo:**

- Settlement cannot come from a Fystack wallet. Gaian returns an unsigned XDR with a memo, and
  Fystack can sign neither an XDR nor a memo, so the payer is always the caller's own address.
- The payer's Stellar account must already be activated, which is a chicken-and-egg for a user who
  is on-ramping because they have no crypto.
- `ramp_users.gaian_user_id` is deliberately not unique: one person can hold several linked
  addresses, each with its own local row, sharing one vendor identity and one KYC.

## Repository layout

```
src/auth/          Stellar signature sign-in, JWTs, purpose-bound nonce challenges
src/profiles/      username claims and reservations
src/wallets/       Fystack MPC wallets and withdrawals
src/ramp/          Gaian identity, KYC, quotes, orders, wallet linking
src/integrations/  vendor clients (Gaian, Fystack) with their own error mapping
src/db/            pool, migrations, repositories, idempotency
src/http/          Fastify app, routes, validation, rate limits, error mapping
scripts/           migration runner and the smoke suites
web/               Next.js frontend
```

`Backend.md` is the source of truth for behaviour: the API surface, the error-code table, the data
model, the vendor traps, and the reasoning behind each decision.
