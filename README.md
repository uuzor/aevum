# Aether Rails

Self-custodial, agent-native stablecoin payment and treasury rails for APAC enterprises, built
natively on Stellar.

Scan a VietQR, settle in USDC on Stellar, pay out to a local bank account — with the keys held by
the user, not by us. The pitch is in [IDEA.md](IDEA.md), the hackathon brief in [H.md](H.md), and
the full technical spec in [Backend.md](Backend.md) (§1–§18, kept in sync with the code).

This repository is the backend. A Next.js frontend lives in [`web/`](web/).

## What works today

Every route below is implemented and verified against the live vendor sandboxes.

Twenty-five routes, all under `/v1`. `:id` is always our own UUID, scoped to the caller.

| Area | Routes | Notes |
| - | - | - |
| Health | `GET /health` | `503` when the database is unreachable |
| Auth | `POST /auth/nonce`, `/auth/verify`, `/auth/refresh`, `/auth/logout`, `GET /me` | sign in by Stellar signature; no passwords |
| Profiles | `PUT /profiles/me`, `GET /profiles/:username` | usernames are reserved atomically; unclaimed reads `404` |
| Ramp identity | `POST /ramp/users`, `GET /ramp/users/:id`, `POST /ramp/users/:id/kyc-link`, `GET /ramp/users/:id/markets`, `POST /ramp/users/:id/wallet` | Gaian KYC, open corridors, linked addresses |
| Ramp orders | `POST /ramp/quote`, `POST /ramp/orders`, `POST /ramp/orders/:id/verify`, `GET /ramp/orders/:id`, `GET /ramp/orders` | quote → order → sign → verify → status → history |
| Off-ramp | `GET /ramp/banks`, `POST /ramp/payout-accounts/verify`, `POST /ramp/sell/quote` | fiat out to a bank account; consumes the same order route |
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
GET  /ramp/orders              the activity feed: this caller's orders, newest first
```

### The off-ramp, end to end

```
GET  /ramp/banks?country=PH                    banks a payout can go to (production-only at Gaian)
POST /ramp/payout-accounts/verify              { country, accountNumber, bankCode } -> { valid, accountName }
POST /ramp/sell/quote                          { country, accountNumber, bankCode, amount } -> quote
POST /ramp/orders                              { quoteId } + Idempotency-Key -> unsigned XDR
   ...the browser signs the same USDC payment as an on-ramp...
POST /ramp/orders/:id/verify                   { txHash } -> verified, refreshed status
GET  /ramp/orders/:id                          direction "off", with the bank it pays
GET  /ramp/orders?direction=off                the feed, payouts only
```

`GET /ramp/orders` pages with an opaque `nextCursor` and reads stored rows, so a page of twenty
costs no vendor calls; `GET /ramp/orders/:id` is the one that refreshes live status.

The order pipeline is shared, because Gaian's is: `placeOrder` consumes a QR quote and a bank quote
the same way, and both produce a USDC payment from the payer. What differs is the quote, and the
order records `direction` and a snapshot of the payout destination so it can never be re-pointed.

Three vendor behaviours shape this flow, and each cost real time to discover:

- **Gaian has no webhook.** KYC approval is learned by polling, and the vendor's read lags its own
  write by ~2.5s, so status reads are cached rather than hammered.
- **An order cannot be built until the payer's account exists on chain.** Gaian reads the payer's
  sequence number from Horizon and answers a bare `500` when the account was never funded. The
  client has to activate the account first, and say why.
- **The first wallet linked to a Gaian user is primary for good.** Linking a second address works
  but never moves settlement, so `POST /ramp/users/:id/wallet` reports `settlementAddress` instead
  of implying otherwise.

Three more belong to the payout side:

- **`listBanks` answers `502` in sandbox** while `quoteDirect` works. The bank list is documented as
  production-only, so the route surfaces `502 VENDOR_UNAVAILABLE` rather than an empty list, which
  would read as "no banks in this country".
- **`verifyAccount` does not validate in sandbox.** A nonexistent account number comes back
  `valid: true` with a canned name, so the route passes the vendor's answer through untouched and
  the smoke pins the shape, not the vendor's opinion of the account.
- **Corridor availability is per identity, not per country.** A Philippine identity is refused a VN
  payout as `403 KYC_REQUIRED`, and a Vietnamese identity is refused the same payout as
  `403 PAYMENT_NOT_PERMITTED` — "Payments are not permitted for your nationality in VN". PH is the
  corridor verified end to end.

## Quickstart

```bash
cp .env.example .env      # fill in Gaian, Fystack, Postgres and auth settings
npm install
npm run db:migrate
npm run dev               # http://localhost:3001 (PORT overrides)
```

Requires Node 22.18+ (the code runs TypeScript directly via type stripping, which is unflagged from
that version) and a Postgres database. CI runs on 22 and 24 is what it is developed on.

### Verification

Seven smoke suites run against the real vendor sandboxes:

```bash
npm run auth:smoke            # sign-in, nonce replay, session lifetime
npm run profiles:smoke        # username claims and reservations
npm run wallets:smoke         # Fystack provisioning, withdrawals
npm run ramp:smoke            # KYC gate, quote, order, verify, wallet linking (28 checks)
npm run offramp:smoke         # payout quote, order, XDR, corridor refusals (15 checks)
npm run db:smoke              # migrations, idempotency, repositories
npm run smoke:integrations    # raw vendor connectivity and signing
npm run typecheck
```

`ramp:smoke` is the interesting one: it decodes the XDR the browser would sign and checks the payer,
destination, amount and memo field by field, because that is the transaction that moves money.

## Status and known gaps

Honest list, so nothing here is mistaken for finished work.

**Proven end to end: the paid leg of an off-ramp.** On 2026-12-18 a payout was funded with real
testnet USDC and the whole chain was observed: quote, order, the envelope paying
`23.8660669 USDC` from the payer to the vendor, the payer signing and Horizon accepting it in ledger
`6311001`, the vendor verifying the hash (`verified and dispatched`), and the order walking
`processing → completed` in six seconds. Transaction
`4a84f34107ffe5e7c7fc2c8fe7473569af13f03c41028244a3d22a157c4b1fd7` on testnet; the balances
reconcile to the stroop on both sides. `npm run paid:leg` reproduces it, spending real testnet USDC
each run, which is why it is not in CI.

The payer account is `npm run stellar:payer`: friendbot XLM, a Circle testnet USDC trustline
(issuer `GBBD47IF6LWK…`), and `-- --buy 50` to swap XLM for USDC on the testnet DEX when the faucet
is slow. The secret stays in `secrets/stellar-payer.json`, which is gitignored.

**Proven: sign-in for both wallet schemes.** A classic wallet signs SEP-53; a Cavos embedded wallet
signs `"Cavos Signed Message:\n<len>\n" + message` with a control key that is a signer on the
account. `/auth/verify` accepts `scheme: "cavos"` with that `signer`, verifies the signature against
it, then confirms the key carries weight on the account. Tested live: both schemes issue a token,
and a signature from a key that is not a signer of the claimed address is rejected.

**Network switching, client side.** The Stellar network is a runtime choice (`aevum/network.ts`),
persisted in localStorage, and the whole read path follows it: Horizon client, passphrase, submit
host, and every React Query key. The switch is wired but mainnet is disabled — the API cannot yet
tell a mainnet row from a testnet one. Two guards are in place: a stored choice that is not enabled
is ignored, and sign-in deduplication is keyed per network.

**Proven: home signs in and opens a session.** `ConnectWalletButton` opens the Cavos modal from the
home card and the header; no EVM connect affordance is left on home. `useCavosSession` then drives
`/auth/nonce` → `/auth/verify` → a stored bearer token, exercised in a browser with a keypair
standing in for Cavos (`status=ready`, real address, JWT issued). Home's balance and activity cards
still read EVM data and are not wired to the Stellar layer yet.

**Proven: the Cavos sign-in modal.** With the app id configured, `openModal()` opens the hosted modal
and the email step renders, so the id and the registered origin are accepted. Completing a login
needs a real mailbox and is not something this repo can assert.

**Unproven end to end: the paid leg of an on-ramp.** The payout direction above proves the payment
and settlement machinery, and the on-ramp shares both — same `placeOrder`, same USDC payment from
payer to vendor. What has *not* been exercised is the on-ramp's own entry point: a QR quote turned
into a paid order. Treat that direction's settlement as inherited rather than demonstrated.

**Unavailable in sandbox: the bank list.** `GET /ramp/banks` is implemented and its failure is
mapped, but Gaian's sandbox answers `502` for it. Until production credentials are in play, a client
has to be told the bank BIN rather than discover it.

**Not built:**

- Sweeps, policy engines, and an approval flow for withdrawals that Fystack holds for review — the
  status is readable, but nothing here approves one.
- Vendor webhook ingestion. `provider_events` and its idempotent insert exist and are smoke-tested,
  but no route consumes them, because neither vendor pushes what this flow needs.
- Any deployment artifact. CI exists (`.github/workflows/ci.yml`): typecheck, a fresh-database
  migration and the three suites that need no vendor account run on every push; the live vendor
  suites run only where sandbox credentials are configured, and are skipped rather than failed
  otherwise.
- Screen-level frontend wiring. `web/` still renders the imported AevumPay UI, which connects an
  EVM wallet and talks to contracts. A complete Stellar client layer exists beside it at
  `web/src/aevum/` — 25 typed API routes, chain reads and writes, wallet adapters — and its sign-in
  path is proven against this API (SEP-53 and Cavos, below). No screen imports it yet.

**Constraints worth knowing before a demo:**

- Settlement cannot come from a Fystack wallet. Gaian returns an unsigned XDR with a memo, and
  Fystack can sign neither an XDR nor a memo, so the payer is always the caller's own address.
- The payer's Stellar account must already be activated, which is a chicken-and-egg for a user who
  is on-ramping because they have no crypto.
- `ramp_users.gaian_user_id` is deliberately not unique: one person can hold several linked
  addresses, each with its own local row, sharing one vendor identity and one KYC.
- The vendor's floor is denominated in USD, not local currency: a 1 PHP payout is refused with
  "Amount must be greater than $0.7". Small-amount validation belongs to the client.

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
