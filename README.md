# Aevum Pay

**A mobile-first stablecoin account for payments and remittance across APAC.**

If you live in this region, moving money usually means paying a cut to several middlemen and waiting
a day for it to land. Aevum Pay takes the phone you already have and turns it into the whole stack:
scan a local QR code, settle in USDC on Stellar in seconds, and send the money out to a local bank
account. The user holds the keys. We never do.

The long version of the pitch is in [IDEA.md](IDEA.md), the hackathon brief in [H.md](H.md), and the
technical spec in [Backend.md](Backend.md) — kept in sync with the code.

> Why "mobile-first" rather than something punchier: the audience for this is a phone with no laptop
> next to it, and that single constraint explains most of the product. Every screen, every flow and
> every vendor choice below follows from it.

## What you can do with it today

- **Pay with a QR.** Scan a VietQR (or paste one), see the amount in USDC and the rate, sign one
  transaction. No card, no account number to type.
- **Get paid.** A username, a QR, or a Stellar address. Someone with any Stellar wallet can send to
  it; the money arrives as USDC in seconds.
- **Swap.** XLM, USDC and the other assets we have verified, at the better of two engines: Stellar's
  built-in DEX or the Aquarius AMMs. Both quotes are shown net, so the route that pays more wins.
- **Cash out to a bank.** Quote a payout to a local account, sign once, and the vendor sends fiat to
  the bank. Verified end to end (see [what is proven](#what-is-proven)).
- **Sign in without a password.** A Stellar signature, or an email through a Cavos embedded wallet
  that is created on the spot and never leaves the device.

Businesses get the same rails with a treasury on top: Fystack MPC wallets, per-wallet limits enforced
at the custodian, and saved payout accounts for repeat payouts. The shared-account model for teams
(parent and child accounts, roles, approval limits) is designed and written up in
[Fystack.md](Fystack.md); it is not built yet.

## Live

| | |
| - | - |
| App | https://aevum-web-six.vercel.app |
| API | https://aevum-api-six.vercel.app |
| Health | https://aevum-api-six.vercel.app/health |

Both run on testnet. The API is a Fastify app mounted as one Vercel function (`api/index.ts`); the app
is a Next.js 16 App Router build. See [Deploying](#deploying).

## How it is put together

| Piece | Who does it | Why |
| - | - | - |
| Settlement | Stellar + USDC | Seconds, fractions of a cent, and a real DEX underneath |
| Wallet | Cavos embedded, or any classic Stellar wallet | An email sign-up for people who have never held a seed phrase |
| Ramps | Gaian | Local rails in (VietQR), local bank out, with the KYC that goes with it |
| Treasury | Fystack | MPC wallets where the vendor cannot sign alone, plus a policy engine |
| Swap routing | Aquarius + Stellar DEX | Two engines quoted net; the provider-fee collector keeps a basis-point cut |

Money is `bigint` stroops everywhere on the server. No floats touch a balance.

## What is proven

The honest version, because a demo is not a product.

**A payout, end to end, with real money.** On 2026-12-18 a testnet USDC payout was funded and the
whole chain observed: quote, order, the envelope paying `23.8660669 USDC` from the payer to the
vendor, the payer signing it, Horizon accepting it in ledger `6311001`, the vendor verifying the hash
and dispatching, and the order walking `processing → completed` in six seconds. Transaction
`4a84f34107ffe5e7c7fc2c8fe7473569af13f03c41028244a3d22a157c4b1fd7`; balances reconcile to the stroop
on both sides. `npm run paid:leg` reproduces it.

**Sign-in, both wallet schemes.** A classic wallet signs SEP-53. A Cavos embedded wallet signs
`"Cavos Signed Message:\n<len>\n" + message` with a control key that must be a signer on the account.
A signature from a key that is not a signer of the claimed address is rejected.

**Swaps that earn.** The Aquarius route charges a provider fee through a collector contract we
deployed on testnet, and the swap screen only prefers it when the user still receives more than the
DEX would pay.

**The screens.** Send, receive, swap, pay, activity, bank and settings are wired to the Stellar layer
in `web/src/aevum/`. The `agents`, `market`, `request`, `checkout` and `setup` screens are still the
earlier EVM prototype and do not talk to this API.

**Private payment, proven on chain.** Two Soroban contracts on testnet, and Groth16 proofs generated
by the caller and verified by the contract. `npm run contracts:smoke` pays three recipients in one
transaction with the fee taken from the same total, then deposits two notes in one call, proves
membership of the pool's Merkle tree without revealing which leaves are its own, and settles both in
one transaction — the deposit and the settlement share no address. Notes are only minted in
denominations (0.1, 1, 10 USDC), so an amount is not a fingerprint, and a settlement moves the pool's
balance once for several payouts. [Contracts.md](Contracts.md) is the honest version: what the pool
hides, what it does not, and why the current trusted setup is a development one.

## Run it locally

```bash
cp .env.example .env      # Gaian, Fystack, Postgres and auth settings
npm install
npm run db:migrate
npm run dev               # http://localhost:3001

cd web && pnpm install && pnpm dev   # http://localhost:3000
```

Needs Node 22.18+ (the server runs TypeScript directly through type stripping) and Postgres. The
frontend is a pnpm workspace of its own under `web/`.

### Verification

Seven smoke suites, all against the real vendor sandboxes:

```bash
npm run auth:smoke            # sign-in, nonce replay, session lifetime
npm run profiles:smoke        # username claims and reservations
npm run wallets:smoke         # Fystack provisioning and withdrawals
npm run ramp:smoke            # KYC gate, quote, order, verify, wallet linking (28 checks)
npm run offramp:smoke         # payout quote, order, XDR, corridor refusals (15 checks)
npm run db:smoke              # migrations, idempotency, repositories
npm run smoke:integrations    # raw vendor connectivity and signing
npm run typecheck
```

`ramp:smoke` is the one that matters: it decodes the XDR the browser would sign and checks the payer,
destination, amount and memo field by field, because that is the transaction that moves money.

## The API

Twenty-nine routes, no version prefix. `:id` is always our own UUID, scoped to the caller.

| Area | Routes |
| - | - |
| Health | `GET /health` |
| Auth | `POST /auth/nonce`, `/auth/verify`, `/auth/refresh`, `/auth/logout`, `GET /me` |
| Profiles | `PUT /profiles/me`, `GET /profiles/:username` |
| Ramp identity | `POST /ramp/users`, `GET /ramp/users/:id`, `POST /ramp/users/:id/kyc-link`, `GET /ramp/users/:id/markets`, `POST /ramp/users/:id/wallet` |
| Ramp orders | `POST /ramp/quote`, `POST /ramp/sell/quote`, `POST /ramp/orders`, `POST /ramp/orders/:id/verify`, `GET /ramp/orders`, `GET /ramp/orders/:id` |
| Banks and payouts | `GET /ramp/banks`, `POST /ramp/payout-accounts/verify`, `GET /ramp/payout-accounts`, `POST /ramp/payout-accounts`, `POST /ramp/payout-accounts/:id/default`, `DELETE /ramp/payout-accounts/:id` |
| Wallets | `POST /wallets/provision`, `GET /wallets`, `POST /wallets/:id/withdraw`, `GET /wallets/:id/withdrawals/:withdrawalId` |

`POST /wallets/provision`, `POST /wallets/:id/withdraw` and `POST /ramp/orders` take an
`Idempotency-Key`. Replaying it returns the original record with `200`; reusing it with a different
body is `409 IDEMPOTENCY_KEY_REUSED`.

### On-ramp, in order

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
GET  /ramp/orders              this caller's orders, newest first
```

### Off-ramp, in order

```
GET  /ramp/banks?country=PH                    banks a payout can go to (production-only at Gaian)
POST /ramp/payout-accounts/verify              { country, accountNumber, bankCode } -> { valid, accountName }
POST /ramp/sell/quote                          { country, accountNumber, bankCode, amount } -> quote
POST /ramp/orders                              { quoteId } + Idempotency-Key -> unsigned XDR
   ...the browser signs the same USDC payment as an on-ramp...
POST /ramp/orders/:id/verify                   { txHash } -> verified, refreshed status
GET  /ramp/orders?direction=off                the feed, payouts only
```

The order pipeline is shared because Gaian's is: `placeOrder` consumes a QR quote and a bank quote the
same way, and both produce a USDC payment from the payer. What differs is the quote, and the order
records `direction` plus a snapshot of the payout destination so it can never be re-pointed.

## Vendor behaviour worth knowing

Each of these cost real time to find, and each is documented where it bites.

- **Gaian has no webhook.** KYC approval is learned by polling, and the vendor's read lags its own
  write by ~2.5s, so status reads are cached rather than hammered.
- **An order cannot be built until the payer's account exists on chain.** Gaian reads the payer's
  sequence number from Horizon and answers a bare `500` when the account was never funded. The client
  has to activate the account first, and say why.
- **The first wallet linked to a Gaian user is primary for good.** Linking a second address works but
  never moves settlement, so `POST /ramp/users/:id/wallet` reports `settlementAddress` instead of
  implying otherwise.
- **`listBanks` answers `502` in sandbox** while `quoteDirect` works, so the route surfaces
  `502 VENDOR_UNAVAILABLE` rather than an empty list that would read as "no banks in this country".
- **`verifyAccount` does not validate in sandbox.** A nonexistent account comes back `valid: true`
  with a canned name, so the route passes the vendor's answer through untouched and the smoke pins the
  shape, not the vendor's opinion of the account.
- **Corridor availability is per identity, not per country.** A Philippine identity is refused a VN
  payout as `403 KYC_REQUIRED`; a Vietnamese identity is refused the same payout as
  `403 PAYMENT_NOT_PERMITTED`. PH is the corridor verified end to end.

## Deploying

Two Vercel projects, both deployed from this repository.

| Project | Root | What it runs |
| - | - | - |
| `aevum-api` | repo root | `api/index.ts` as one Node function, every path rewritten to it |
| `aevum-web` | `web/` | `next build`, framework-detected |

The API entry is the same Fastify app `src/server.ts` runs, minus `listen`. The background timers that
sweep expired sessions and settle pending Fystack wallets become request-triggered maintenance, at
most once a minute per instance, because a serverless instance is frozen between requests.

`vercel.json` at the repository root belongs to the API project. Deploy it from the root:

```bash
vercel deploy --prod            # aevum-api
```

Deploy the app from `web/`, which has no `vercel.json` of its own:

```bash
cd web && vercel deploy --prod  # aevum-web
```

Environment variables live in the Vercel projects, not in the repo. `AUTH_DOMAIN` is bound into every
signed message, so it must match the origin the app is served from; `CORS_ORIGINS` allows that origin
to call the API; `TRUST_PROXY=1` keeps per-IP rate limits honest behind the edge.

## Status and known gaps

**Not built yet:**

- Shared accounts, roles and approval limits on top of Fystack. The design is in
  [Fystack.md](Fystack.md); no code.
- Approving a Fystack withdrawal that is held for review. The status is readable; nothing here
  approves one.
- Vendor webhook ingestion. `provider_events` and its idempotent insert exist and are smoke-tested,
  but no route consumes them, because neither vendor pushes what this flow needs.
- Mainnet. The client can switch networks and the read path follows, but the API cannot yet tell a
  mainnet row from a testnet one, so mainnet stays disabled.

**Constraints worth knowing before a demo:**

- Settlement cannot come from a Fystack wallet. Gaian returns an unsigned XDR with a memo, and
  Fystack can sign neither, so the payer is always the caller's own address.
- The payer's account must already be activated, which is a chicken-and-egg for someone on-ramping
  because they have no crypto. Every new Stellar account also costs ~1 XLM in reserve, and Fystack
  will not fund it.
- `ramp_users.gaian_user_id` is deliberately not unique: one person can hold several linked
  addresses, each with its own local row, sharing one vendor identity and one KYC.
- The vendor's floor is denominated in USD, not local currency: a 1 PHP payout is refused with
  "Amount must be greater than $0.7". Small-amount validation belongs to the client.
- The on-ramp's paid leg is inherited, not demonstrated: the payout direction proves the payment and
  settlement machinery, and the on-ramp shares both, but a QR quote turned into a paid order has not
  been exercised.

## Repository layout

```
api/               Vercel entry: the Fastify app as a serverless function
src/auth/          Stellar signature sign-in, JWTs, purpose-bound nonce challenges
src/profiles/      username claims and reservations
src/wallets/       Fystack MPC wallets and withdrawals
src/ramp/          Gaian identity, KYC, quotes, orders, payout accounts
src/integrations/  vendor clients (Gaian, Fystack) with their own error mapping
src/db/            pool, migrations, repositories, idempotency
src/http/          Fastify app, routes, validation, rate limits, error mapping
scripts/           migration runner, the smoke suites, the collector and contract deploys
contracts/         Soroban contracts: batch-pay, shield-pool (Rust workspace)
circuits/          the Groth16 withdrawal circuit, its build, and the live prover
web/               Next.js app, and the Stellar client layer in web/src/aevum/
```

## Reading list

- [Backend.md](Backend.md) — the source of truth for behaviour: API surface, error codes, data model,
  vendor traps, and the reasoning behind each decision.
- [Fystack.md](Fystack.md) — what to build on the custody layer: shared accounts, roles, limits.
- [Bridging.md](Bridging.md) — whether any bridge exposes an integrator fee. None does.
- [Aggregator.md](Aggregator.md), [Resource.md](Resource.md) — what can be aggregated on Stellar today,
  and what the sponsors actually offer.
- [Contracts.md](Contracts.md) — batch pay and the shielded pool: the circuit, the note model, what
  stays private, and the limits of a development ceremony.
