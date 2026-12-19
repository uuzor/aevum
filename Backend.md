# Backend Architecture

Status: **draft for review**. Scope: the thin trusted core behind Aether Rails.

---

## 1. What this service is for

The backend exists for exactly four things a browser cannot safely do:

1. **Hold secrets.** Fystack and Gaian both sign requests with a secret that must never reach a
   client. Every call to them is proxied.
2. **Store identity.** Usernames, avatars, and the mapping from a Stellar address to its
   Fystack sub-wallets.
3. **Prove who is asking.** Sign-In With Stellar plus a permission check on every mutating route.
4. **Sign for vendor-custodied wallets.** A Fystack sub-account can only be moved with an API key
   we hold, so sends from those accounts go through `POST /wallets/:id/withdraw`. This is the one
   place the backend participates in a transfer rather than merely recording one.

Everything else lives elsewhere on purpose:

| Concern | Where it lives |
| - | - |
| Balances, token lists, account state | Browser → Soroban RPC / Horizon, read directly |
| Transaction building and signing | Browser for user-held wallets; **this service** for Fystack wallets, whose API key is server-side |
| Custody, approvals, spending limits | **Fystack** — MPC wallets, Approval Groups, Auto-Approval Limit |
| Fiat on/off-ramp | **Gaian** — proxied by this service |
| Batch send, spend-and-save | Native Stellar multi-operation transactions |
| Privacy | Confidential Tokens (out of scope for v1) |

There is **no custom smart contract** in v1. Fystack already ships M-of-N approvals, per-wallet
approval thresholds and auto-approval limits; reimplementing them on-chain would duplicate
audited code, move custody out of the MPC wallet, and add Soroban storage-TTL risk.

---

## 2. Shape

```
Browser (Next.js)
  ├─ reads balances / account state ──► Soroban RPC + Horizon (direct, no backend)
  ├─ signs with user wallet ──────────► Freighter/Varial/MetaMask, or Cavos
  └─ calls this API ──────────────────► Fastify
                                          ├─► Postgres (profiles, wallets, ramp state)
                                          ├─► Fystack API (provisioning, secrets server-side)
                                          └─► Gaian API (quote/order/KYC, secrets server-side)
```

Stack: Node 22+, TypeScript, Fastify, Postgres + Drizzle. SQLite is fine for local dev. Use
Postgres anywhere real — not for schema features, but because the idempotency guarantee leans on
concurrent unique-constraint enforcement and `TIMESTAMPTZ` semantics.

---

## 3. Design decisions

**D1 — Proxy, never embed.** Fystack and Gaian secrets are server-only. The client bundle gets
zero credentials; only `NEXT_PUBLIC_*` non-secrets. This is why the ramp routes exist at all.

**D2 — No balance cache.** The browser reads balances from Horizon/RPC. A cache would need
invalidation, reconciliation and an indexer, and would be wrong at the worst moment. If we find
ourselves adding one, the design has drifted.

**D3 — The backend does not enforce money rules.** Spending limits, approval thresholds and
allowlists are Fystack's job. Duplicating them here would create two sources of truth that will
disagree, and the backend would be the one that is wrong.

**D4 — Agents hold their own keys.** Agent keypairs are generated client-side and never sent to
us. An agent therefore needs no account here — it signs its own Stellar transactions. We store
only agent *metadata* (name, avatar) in the profiles table.

**D5 — One wallet per agent.** Fystack policy rules key off amount, USD value, destination and
internal wallet — not on caller identity. Giving each agent its own wallet is what makes
per-agent limits expressible using the vendor's own primitives.

**D6 — Revocable sessions.** The JWT carries `sub` (address) and `sid` (session id). Every `sid`
is backed by a `sessions` row, so a token can be revoked on logout or on suspicion instead of
being trusted until expiry. Tokens are short-lived and never accepted without a live session.

**D7 — Money-moving writes are idempotent.** Every route that creates a money-moving or
resource-creating record requires a client-supplied `reference_id`. A retry with the same key
returns the original record rather than a second order; the same key with a different payload is
a `409`. This is the only defence against double-spend at this layer — Gaian and Fystack each
have their own idempotency, but they key on their own identifiers, not ours.

**D8 — Approvals are configured, not rebuilt.** An API-created withdrawal returns
`PENDING_APPROVAL` by default, but a policy rule with effect `ALLOW` makes it skip the approval
queue. The docs state it ("Allow bypasses approval: if a rule matches with an Allow effect and
nothing denies, the action skips the approval queue and proceeds") and the withdrawal response
carries `approval_bypassed_by_policy` to confirm which path was taken. So there is a fully
API-driven withdrawal path: we **configure** Fystack's engine rather than replacing it.

Rules can be scoped by `principal.initiator_type` (`user` | `api_key`), `withdrawal.value_usd`,
`withdrawal.amount`, `withdrawal.recipient_address`, `withdrawal.address_book_id` and `wallet.id`,
and `Deny` always beats `Allow`. That is the per-agent limit primitive — amount caps, recipient
allowlists, and a distinction between our backend's withdrawals and a user's — enforced by the
vendor.

The prerequisite is smaller than it first appeared, but the friction is elsewhere.
`PolicyCreateRequest` needs a real UUIDv4 `approval_group_id` and no endpoint lists approval
groups — however every workspace ships a **Default Approval Group** (`threshold: 1`,
`is_default: true`) whose id can be read off any existing policy. The real cost is that **every
policy mutation is approval-gated**: create, rule edit and wallet attachment each return
`status: pending_approval` and take effect only once the group signs. A policy with
`wallet_ids: []` has no effect at all, and attaching it is a separate approval.

Conditions must also target the initiator correctly. `principal.role` describes a **web session's**
workspace role, so a backend integration needs `principal.initiator_type == "api_key"` (plus
`principal.api_key_id` for precision). A rule keyed on `principal.role` silently never fires for
backend-originated withdrawals — it fails open into the approval queue, which looks like the
policy being ignored.

Spends that fall outside an allow rule still land in `PENDING_APPROVAL`, and only a workspace
member with a dashboard session plus a fresh 2FA code can clear them — an API key cannot approve,
by design. That residual case is handled by popup handoff (§4.5), never by relaying credentials.

---

## 4. Components

### 4.1 Auth and permissions

Sign-In With Stellar (SEP-53 style signed message).

```
POST /auth/nonce   { address }                                     -> { nonce, expiresAt }
POST /auth/verify  { address, nonce, signature, signer?, scheme? }  -> { token, expiresAt }
```

- `POST /auth/nonce { address }` returns `{ nonce, domain, expiresAt }`. The client signs a
  message containing domain, nonce and expiry, so a signature harvested on another site cannot be
  replayed here.
- Nonces are 5-minute and several may be outstanding per address. A nonce is consumed on
  **successful** verification only: consuming on failure would let anyone lock a user out by
  requesting a nonce for their address and then posting a garbage signature.
- Signature is verified against the public key derived from `address`; a malformed address is a
  400, never a 500.
- JWT carries `sub` (address) and `sid` (session id), TTL 15 minutes, refreshed via
  `POST /auth/refresh` against a live session. Without a refresh route every user is logged out
  every 15 minutes.
- `sid` maps to a `sessions` row, so `POST /auth/logout` revokes immediately rather than waiting
  for expiry.

The signed text is issued by the server, never composed by the client:

```
{domain} wants you to sign in with your Stellar account:
{address}

Nonce: {nonce}
Issued At: {issuedAt}
Expires At: {expiresAt}

Signing proves you control this account. This signature cannot move funds.
```

`POST /auth/nonce` returns that exact string as `message`, `auth_nonces` stores it, and
verification checks the signature against the stored bytes. Nothing is reconstructed at verify
time, so the two sides cannot drift apart on formatting.

Signatures are SEP-53 — `sha256("Stellar Signed Message:\n" + message)`, signed with ed25519 over
the hash — because that is what Freighter, xBull and the Stellar SDK produce for `signMessage`.
Signing the unhashed bytes instead produces a signature no wallet will ever match.

A nonce is consumed only after the signature verifies, in a single `DELETE … RETURNING`. Burning it
on a failed attempt would let anyone lock a user out by requesting a nonce for their address and
then posting garbage.

### Embedded wallets (`scheme: "cavos"`)

Cavos derives a classic `G…` account from the user's identity and signs with a **control key** that
is a signer on that account — not necessarily the account address itself. Two differences matter:

- The signed payload is `"Cavos Signed Message:\n" + <byte length> + "\n" + message`, signed as
  raw ed25519 bytes. It is not SEP-53, and the two prefixes are not interchangeable. The length is
  a byte count: Cavos prefixes the UTF-8 bytes it is about to sign, so any non-ASCII character
  would otherwise produce a different prefix.
- The signature comes from the control key, so the proof names it:

```
POST /auth/verify { address, nonce, signature, scheme: "cavos", signer: "G…control" }
```

`scheme` defaults to `sep53`, which is unchanged for every classic wallet. For `cavos` the server
verifies the signature against `signer`, then requires `signer` to carry weight on `address`
(`/accounts/{address}/signers`), failing closed when Horizon cannot answer. Without that second
check anyone could sign with their own key and claim an address they do not control.

A `signer` presented without `scheme: "cavos"` is rejected: SEP-53 signs with the account key, so a
different signer is a different claim rather than a variant of the same one.

`POST /auth/refresh` accepts an expired token as long as its session is live. The session row is
what grants access; the 15-minute token is only proof of possession. Rejecting expired tokens here
would make the TTL equivalent to being logged out every 15 minutes.

Sign-in requires an ed25519 account. A contract account (`C...`) has no key to verify a signature
against, so `/auth/nonce` and `/auth/verify` reject it with `INVALID_ADDRESS`; smart-wallet users
need a separate path (passkey or Soroban auth) that v1 does not have. `profiles.address` still
accepts `C...`, because a profile may exist for an account this service never authenticates.

Error codes are listed in one table in §5.

Permission rules — deliberately few, and each provable:

| Rule | Enforcement |
| - | - |
| Act only as yourself | Every mutating route asserts `row.owner_address === jwt.sub` |
| No cross-address reads | `GET /wallets`, `/me`, `/ramp/*` filter by `jwt.sub` |
| Cannot claim another's wallet | `wallets.fystack_wallet_id` is unique; provisioning writes `owner_address` |
| Usernames are unambiguous | Charset `[a-z0-9_]{3,20}`, reserved list, DB unique constraint |
| Abuse limits | Per-address rate limits on `/auth/*`, `/wallets/provision`, `/ramp/quote` |

### 4.2 Profiles

One table serves usernames, avatars and agent metadata.

```sql
profiles(
  address     TEXT PRIMARY KEY,          -- Stellar G... or C...
  username    TEXT UNIQUE,               -- nullable; [a-z0-9_]{3,20}
  avatar_url  TEXT,                      -- https: only, stored, never fetched by us
  kind        TEXT NOT NULL DEFAULT 'human',  -- human | agent
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
)
```

`avatar_url` is validated on write (`https:` scheme, length cap) and **never fetched
server-side**, so there is no SSRF surface. A "sample image url" the user pastes is data, not a
request.

Username resolution powers flow 3 (request payment by username). Whether the two parties have
transacted before is a query against indexed transfer history — see §7 open item.

Three rules that are not obvious from the table:

- **Case is folded on write.** `Alice` is stored as `alice`, so two accounts cannot differ only by
  case. The client sends whatever the user typed; the canonical form comes back in the response.
- **Some names are reserved.** `admin`, `support`, `aether`, `official` and about two dozen others
  are refused. A username here is a payment destination, so a stranger who registers `support` is
  collecting payments meant for us — the reserved list is an impersonation control, not a style
  preference.
- **Lookup requires a session.** Resolving a name to an address is the feature, so the address is
  returned; making that callable without a session would turn it into an anonymous
  name-to-address harvesting endpoint.

### 4.3 Wallet providers

The UI treats every account identically; three custody models sit behind one interface.

```ts
interface WalletProvider {
  address(account): Promise<string>
  balances(account): Promise<Balance[]>          // may be client-side only
  capabilities: {
    holdsKeys: 'user' | 'vendor'
    serverCanSign: boolean
    needsApproval: boolean
  }
}
```

| Provider | Custody | Signing | Used for |
| - | - | - | - |
| External | user | browser (Stellar Wallets Kit) | users who bring a wallet |
| Cavos | user, via passkey; Cavos operates the infrastructure | Cavos | social-login users — **unverified, see §7** |
| Fystack | vendor (MPC 2-of-3); vendor **plus your cosigner** for `hd_mpc` | this service → Fystack, approval-gated | sub-accounts, joint accounts, agents |

Only Fystack is provisioned by this backend (`POST /wallets/provision`). External wallets need
no provisioning; Cavos is a client-side SDK.

### 4.4 Ramp (Gaian)

Server-side HMAC proxy over a strictly ordered chain, **verified live in sandbox end to end**:

```
createUser → createWallet(stellar) → submitKyc → quote → placeOrder → sign+broadcast → verifyOrder → status
```

| Step | Verified result |
| - | - |
| `createUser` | returns `userId` |
| `createWallet` | links the Stellar address; an address can be linked **once only** (`409 wallet address already registed`) |
| `submitKyc` | **auto-approves in sandbox** with synthetic data and no documents → `kycStatus: "APPROVED"` |
| `getMarkets` | all 8 markets become `APPROVED` **after** KYC — market status is derived from user KYC, not a separate ops step |
| `quote` | real quote: `20,000 VND → 0.9688045 USDC`, rate `25804.9999`, route 5 |
| `placeOrder` | `awaiting_deposit`, returns a **pre-built unsigned Stellar XDR**, a deposit address and a memo |

Two preconditions for `placeOrder`, both found by attempting it rather than reading about it:

- **The payer's account must already exist on chain.** Gaian builds the deposit transaction with
  the payer's address as source, which means reading that account's sequence number from Horizon.
  An address that was never funded has none, and the vendor answers `500 Internal server error` —
  no hint that funding is the problem. For an on-ramp this is a chicken-and-egg: the user is
  on-ramping because they have no crypto, but they need an activated Stellar account first. The
  client must check `GET /accounts/{address}` on Horizon and fund/activate before ordering, and
  the UI has to say so, because the API cannot diagnose it from the vendor's 500.
- **A quote can be placed once.** Reusing a `quoteId` returns `400 order already submitted for
  this quote`. The vendor has no idempotency of its own, so our `Idempotency-Key` is the only
  thing standing between a double-click and a duplicate order — and it has to be checked
  *before* the vendor call, not after.

Traps that cost real time:

- **`amount` is in the QR's fiat currency, not USDC.** `20000` means 20,000 VND. The floor is
  10,000 VND (`400 Amount must be at least 10,000 VND`).
- **Nationality is gated against the destination market.** A VN national paying into a VN QR gets
  `403 Payments are not permitted for your nationality in VN`; SG/TH/ID/US/JP all pass. It reads
  exactly like the KYC error, so do not "fix" it by resubmitting KYC.
- `getUserById` lags `submitKyc` by ~2.5s and returns `NOT_STARTED` in between. Poll; never treat
  the first read as final. This is the same lag that makes the hosted flow need polling.
- **`generateKycLink` without `callbackUrl` returns `401 Signature verification failed`.** The SDK
  marks `callbackUrl` optional, but omitting it makes the SDK sign a body of `{}` while the
  gateway canonicalises the received body to `''`, so the signatures differ. It is a signing bug,
  not an auth failure — retrying will never help. Pass a real URL; passing `""` is worse, because
  that reaches the vendor and comes back as `500 Failed to generate KYC link`.
- **An unfunded payer address makes `placeOrder` return a bare `500`.** Nothing in the response
  says "fund the account"; the cause is a missing sequence number on the source account.
- **`quote` and `placeOrder` refuse for reasons that look like KYC but are not.** A `403` is
  either "KYC not approved" or "nationality not permitted in this market", and only the message
  tells them apart — the API maps them to `KYC_REQUIRED` and `PAYMENT_NOT_PERMITTED` by matching
  on the vendor's wording, which is the one place this service depends on a vendor string.
- **The first wallet linked to a user is primary for good.** `createWallet` documents it and no
  endpoint changes it, so linking a second address succeeds (`isPrimary: false`) and both resolve
  to the same user — but every order still pays from the first. A settlement-address route is
  therefore impossible, and the wallet route reports `settlementAddress` rather than pretending
  otherwise.
- **Markets never refuse a pre-KYC user.** `getMarkets` answers `200` with all eight markets
  `NOT_STARTED`; the refusal lives on quote and order. Reading the market list to decide whether
  someone is verified gives the wrong answer.
- `submitKyc` enforces global uniqueness on `email` and `nationalId` (`409 already in use`), so a
  retry needs fresh values.
- An address links to only one Gaian user. Recover the existing one with
  `getUserByWallet({ walletAddress })` — the parameter is `walletAddress`, not `address` —
  instead of creating a second user that can never quote (`404 User not found`).

**The settlement leg is the real constraint.** Gaian returns an unsigned XDR that pays USDC to its
deposit address with a text memo (`22f68c1bb870` in the test run). The paying wallet must sign that
exact transaction. Freighter/Varial/Cavos can. **A Fystack wallet cannot**: `request-withdrawal`
accepts only `asset_id`, `amount` and `recipient_address` — there is no memo field anywhere in the
spec — and signing an arbitrary XDR is the Web3-signing path that returns `403 code 2414`. So
buy/sell works from user-held wallets and cannot work from Fystack sub-accounts until Fystack
enables XDR signing or memo support.

- `generateKycLink` (hosted KYC) is the product path; `submitKyc` is the sandbox shortcut. We never
  receive or store identity documents.
- Prefund is **off** on this tenant (`organization isn't prefund type`), which is the model we
  want: the user pays from their own Stellar wallet, on-chain.
- `chainId: 148` is Stellar; settlement currency `USDC`. Orders expire in ~5 minutes, so
  quote → order → sign must be one continuous flow with no round trip to the user in between.

#### The KYC leg: there is no webhook

The intended flow was "check KYC, mint a link, wait for the webhook". **The last step does not
exist.** Gaian exposes no webhook, no callback registration and no signing secret: the SDK's 27
source files contain no webhook module, `@gaian-network/sdk` never mentions one, and the hosted
session's `callbackUrl` is documented as *"the Didit flow redirects there on completion"* — a
browser redirect to a page of ours, not a server-to-server event. A redirect is a hint that the
user came back, not proof that KYC passed, and it never arrives at all if the user closes the tab.

So approval is **learned by polling**, which is why the flow is ordered this way:

```
POST /ramp/users              -> create (or recover) the Gaian user, kycStatus NOT_STARTED
POST /ramp/users/:id/kyc-link -> { kycUrl } pointing at verify.didit.me/session/...
   user completes KYC in the browser, returns to RAMP_KYC_CALLBACK_URL (a client route)
GET  /ramp/users/:id          -> poll; the status becomes terminal (APPROVED / REJECTED)
GET  /ramp/users/:id/markets  -> every market flips to APPROVED once KYC clears
```

Three things that make the polling safe:

- **Terminal states end it.** `APPROVED` and `REJECTED` are final; everything else may still move.
- **Readings younger than 5 seconds are served from our row**, so a client polling while the user
  sits on the Didit screen does not become a stream of vendor calls.
- **`REJECTED` is a real outcome.** The user is not approved, the markets stay closed, and the fix
  is another KYC attempt, not a retry of the same call.

Markets do **not** refuse a pre-KYC user: the call returns `200` with all eight markets
`NOT_STARTED`, and they flip to `APPROVED` together once KYC clears. The gate that refuses is on
quote and order, not on markets — read `kycApproved` from the user, not from the market list.

### 4.5 Approvals and handoff

A withdrawal either clears a policy `ALLOW` rule and executes immediately, or lands in
`PENDING_APPROVAL`. The second case has no API escape hatch: approving needs a **dashboard
session** and a **fresh 2FA code**, and Fystack states the intent plainly — "so an integration
cannot approve its own orders."

Two shortcuts are therefore ruled out, and both are worth writing down because they look
attractive:

- **No iframe.** Both dashboard hosts send `x-frame-options: DENY` and
  `content-security-policy: frame-ancestors 'none'`. Embedding the approval screen is blocked by
  the vendor precisely to stop a money-approval prompt being clickjacked.
- **No credential relay.** There is no login endpoint to mint a dashboard session, and even if
  there were, our backend would become a broker for every user's Fystack account and would have to
  handle their 2FA codes. One server compromise would hand over everyone's custody.

So the residual flow is a **popup handoff**: our UI shows the pending withdrawal with its amount
and approver count, "Review & approve" opens the Fystack dashboard in a popup where the user
authenticates and clears 2FA, and our backend polls `GET /wallets/:id/withdrawals/:wid` so the card
resolves in place. The approval surface stays theirs; the record, state and audit stay ours.

---

## 5. API surface

Twenty-five routes. Everything is `/v1`.

```
POST   /auth/nonce                         { address, purpose? } -> challenge to sign
POST   /auth/verify
POST   /auth/refresh
POST   /auth/logout
GET    /me

PUT    /profiles/me                        { username?, avatarUrl? } -> 200 profile
GET    /profiles/:username                 -> 200 profile, 404 if unclaimed

POST   /ramp/users                         -> 201 user created for this caller, 200 when one exists
GET    /ramp/users/:id                     -> 200 user (refreshes KYC if stale)
POST   /ramp/users/:id/kyc-link            -> 200 { kycUrl, kycStatus }
POST   /ramp/users/:id/wallet              { address, nonce, signature } -> 200 { wallet }
GET    /ramp/users/:id/markets             -> 200 { markets }

POST   /ramp/quote                         { qrString, amount, chainId?, settlementCurrency? } -> 200 quote
GET    /ramp/banks?country=PH              -> 200 { country, banks }, 502 when the vendor has none
POST   /ramp/payout-accounts/verify        { country, accountNumber, bankCode } -> 200 { valid, accountName }
POST   /ramp/sell/quote                    { country, accountNumber, bankCode, amount } -> 200 payout quote
POST   /ramp/orders                        { quoteId } + Idempotency-Key -> 201 order, 200 on replay
POST   /ramp/orders/:id/verify             { txHash } -> 200 { verified, statusLabel, order }
GET    /ramp/orders                        ?limit&cursor&direction -> 200 { orders, nextCursor }
GET    /ramp/orders/:id                    -> 200 order (refreshes status if stale)

POST   /wallets/provision                  { label?, walletType? } -> 201 wallet, 200 on replay
GET    /wallets                            -> { wallets }
POST   /wallets/:id/withdraw               { assetId, amount, recipientAddress } -> 202, 200 on replay
GET    /wallets/:id/withdrawals/:wid       -> PENDING_APPROVAL | PROCESSING | SUCCESS | FAILED
```

Every route that creates a money-moving or resource-creating record — `/wallets/provision`,
`/wallets/:id/withdraw`, `/ramp/orders` — requires an `Idempotency-Key` header, persisted as
`reference_id`. Replaying the key returns the original record with `200` and the same body;
reusing it with a different payload returns `409 IDEMPOTENCY_KEY_REUSED`.

`:id` in every `/wallets/*` and `/ramp/*` route is **our** internal UUID, resolved as
`WHERE id = :id AND owner_address = jwt.sub`. Vendor identifiers never travel through a path
parameter — that is the shortest route to an IDOR. Likewise the Gaian `userId` used by
`/ramp/quote` is read from `ramp_users` for the authenticated address, never taken from the
request body.

`POST /wallets/:id/withdraw` exists because a Fystack sub-account cannot be signed in the browser:
the API key lives here. It is the one money-moving route that is not a mere record write, so it
carries `Idempotency-Key`.

All twenty-five are built and covered by the smoke suites. The status codes are part of the
contract — `201` and `202` mean "accepted now", `200` means "you already asked for this".

The caller's key is **not** forwarded to Fystack. Fystack rejects any `X-Idempotency-Key` that is
not a UUID, and this API deliberately accepts readable keys like `order:12345`, so the vendor key
is a name-based UUID derived from `sha256(owner + ':' + key)`. Deterministic derivation preserves
the only property that matters: the same caller and key still collapse to one withdrawal.

Fystack's creation response is **not** a reliable status signal: when a policy `ALLOW` rule
matches, `withdrawal.status` still says `PENDING_APPROVAL` while `auto_approved` and
`approval_bypassed_by_policy` are both `true`. Branch on those two booleans, then poll
`GET /wallets/:id/withdrawals/:wid` — a bypassed withdrawal goes `PENDING_APPROVAL → EXECUTED →
SUCCESS` in roughly ten seconds. Return `APPROVAL_REQUIRED` with the popup handoff URL (§4.5) only
when both booleans are `false`.

`POST /ramp/users/:id/wallet` must reject any `address` the caller does not control — accept only
an address already in `wallets` for `jwt.sub`, or the session's own connected address. Otherwise
a user can point their ramp settlement at an address they cannot sign for.

Errors are `{ error: { code, message, details? } }`. Every failure — transport, auth, and vendor —
resolves to one of the codes below, so the UI can branch without parsing vendor strings:

| Code | Status | Meaning |
| - | - | - |
| `VALIDATION_FAILED` | 400 | body missing or malformed; `details.field` names the offender |
| `INVALID_ADDRESS` | 400 | not a valid ed25519 Stellar public key |
| `UNAUTHORIZED` | 401 | no bearer token on a protected route |
| `TOKEN_INVALID` | 401 | token fails signature, issuer, or claim checks |
| `TOKEN_EXPIRED` | 401 | token past `exp`; `/auth/refresh` still accepts it |
| `SESSION_NOT_LIVE` | 401 | session revoked or past its own expiry |
| `NONCE_NOT_FOUND` | 401 | unknown nonce, or one already consumed |
| `NONCE_EXPIRED` | 401 | nonce past its 5-minute window |
| `INVALID_SIGNATURE` | 401 | signature does not match the issued message |
| `NOT_FOUND` | 404 | no route for this method and path |
| `PROFILE_NOT_FOUND` | 404 | no profile claims that username |
| `USERNAME_UNAVAILABLE` | 409 | name is taken (`reason: taken`) or reserved (`reason: reserved`) |
| `RAMP_USER_NOT_FOUND` | 404 | no ramp user for this caller, or the id is not a UUID |
| `RAMP_QUOTE_NOT_FOUND` | 404 | no quote with that id for this caller |
| `RAMP_ORDER_NOT_FOUND` | 404 | no ramp order with that id for this caller |
| `ADDRESS_NOT_SELF_CUSTODIED` | 400 | that address is held by Fystack and cannot sign a deposit transaction |
| `ADDRESS_ALREADY_LINKED` | 409 | that address already belongs to a different ramp identity |
| `KYC_REQUIRED` | 403 | Gaian refused because KYC is not approved |
| `PAYMENT_NOT_PERMITTED` | 403 | Gaian refused because the payer's nationality is not accepted in that market |
| `QUOTE_EXPIRED` | 409 | the quote is past `expiresAt`; request a new one |
| `VENDOR_REFUSED` | 400 | Gaian understood and refused it; `message` is the vendor's own payer-facing text |
| `WALLET_NOT_FOUND` | 404 | no wallet with that id for this caller |
| `WITHDRAWAL_NOT_FOUND` | 404 | no such withdrawal, or it belongs to another wallet |
| `INVALID_WALLET_TYPE` | 400 | `walletType` is not `mpc`, `hd_mpc` or `standard` |
| `INVALID_AMOUNT` | 400 | amount is not a positive decimal string of at most 18 places |
| `INVALID_RECIPIENT` | 400 | recipient is not a Stellar account or contract id |
| `WITHDRAWAL_REJECTED` | 400 | Fystack understood and refused it (dust guard, no balance) |
| `WALLET_PENDING` | 409 | Fystack creation still in flight |
| `IDEMPOTENCY_KEY_REUSED` | 409 | same `reference_id`, different payload |
| `APPROVAL_REQUIRED` | 202 | Fystack returned `PENDING_APPROVAL`; body carries the popup URL |
| `RATE_LIMITED` | 429 | `details.retryAfterSeconds` says when to retry |
| `UPSTREAM_UNAVAILABLE` | 502 | vendor 5xx |
| `INTERNAL_ERROR` | 500 | logged with the vendor text, returned without it |

The vendor rows are reserved: their statuses are fixed here so those routes implement them
consistently instead of each inventing one. `APPROVAL_REQUIRED` is `202` rather than an error
because the withdrawal is accepted and awaiting a human.

Vendor error bodies are logged, never returned verbatim.

---

## 6. Data model

Implemented in `src/db/migrations/001_init.sql` (Neon Postgres). `npm run db:migrate` applies it,
`npm run db:smoke` proves it against the live instance.

`003_pending_resources.sql` makes `wallets.fystack_wallet_id`, `wallets.address` and
`withdrawals.fystack_id` nullable. A row is written the moment we accept the request, which is
before the vendor has confirmed anything, and at that instant those values genuinely do not exist.
A placeholder would be worse than a null: it is indistinguishable from a real id and could be sent
to Fystack as one. `UNIQUE (chain, address)` still holds, because Postgres treats nulls as distinct.

```sql
profiles(address PK, username UNIQUE, avatar_url, kind human|agent, created_at, updated_at)

wallets(
  id uuid PK, owner_address -> profiles, fystack_wallet_id uuid UNIQUE,
  address, chain DEFAULT 'stellar', label, wallet_type mpc|hd_mpc|standard,
  status pending|ready|failed, reference_id, request_hash, created_at, updated_at,
  UNIQUE (owner_address, reference_id), UNIQUE (chain, address)
)

ramp_users(
  id uuid PK, owner_address -> profiles UNIQUE, gaian_user_id, kyc_status,
  created_at, updated_at
)
-- gaian_user_id is not unique: one vendor identity can back several local
-- accounts, one per linked wallet. KYC lives on the identity, orders on the row.

ramp_quotes(
  id uuid PK, owner_address -> profiles, quote_id UNIQUE, direction on|off,
  payout_country, payout_bank_code, payout_account_number, payout_beneficiary_name,
  fiat_amount, fiat_currency, settlement_amount, settlement_currency, exchange_rate,
  expires_at, created_at,
  CHECK (direction = 'on' OR payout_country, payout_bank_code, payout_account_number
         are all present)
)

ramp_orders(
  id uuid PK, owner_address -> profiles, gaian_order_id UNIQUE, quote_id,
  direction on|off, payout_country, payout_bank_code, payout_account_number,
  payout_beneficiary_name,
  status, status_label, fiat_amount NUMERIC(20,2), fiat_currency,
  settlement_amount NUMERIC(38,18), settlement_currency,
  deposit_address, memo, encoded_transaction, expires_at, tx_hash,
  reference_id, request_hash, created_at, updated_at,
  UNIQUE (owner_address, reference_id)
)

withdrawals(
  id uuid PK, owner_address -> profiles, wallet_id -> wallets ON DELETE RESTRICT,
  fystack_id UNIQUE, status, amount NUMERIC(38,18), asset_id, asset_symbol,
  recipient_address, auto_approved, policy_bypassed, tx_hash, error_reason,
  reference_id, request_hash, created_at, updated_at,
  UNIQUE (owner_address, reference_id), CHECK (amount > 0)
)

sessions(id uuid PK, address, created_at, expires_at, revoked_at)
auth_nonces(address, nonce, expires_at, PRIMARY KEY (address, nonce))

provider_events(
  id uuid PK, provider fystack|gaian, event_id, event_type, payload jsonb,
  received_at, processed_at, UNIQUE (provider, event_id)
)
```

Five additions to the original sketch, each forced by something the integrations actually do:

- **`request_hash` on every idempotent table.** §5 promises `409 IDEMPOTENCY_KEY_REUSED` when a key
  is reused with a different body, but `(owner_address, reference_id)` alone cannot tell the two
  cases apart. The hash is what distinguishes a safe replay from a misdirected retry.
- **`withdrawals.amount`, `asset_id`, `recipient_address`.** The original row recorded that a
  withdrawal happened but not what it moved. That is not a ledger. `amount > 0` is a CHECK.
- **`ramp_orders` settlement and deposit fields.** Gaian returns a deposit address, a text memo and
  an expiry alongside the XDR. Without them a pending order cannot be reconciled or re-offered
  after a page refresh, and the memo is the only thing tying an on-chain deposit back to the order.
- **`provider_events`.** Vendor webhooks are at-least-once. `UNIQUE (provider, event_id)` makes a
  replayed delivery harmless, decided by the database rather than by a read-then-write that races.

Two conventions worth keeping:

- **Status columns that mirror a vendor state machine carry no CHECK** — `withdrawals.status`,
  `ramp_orders.status`, `ramp_users.kyc_status`. If Fystack adds a state, a CHECK would reject the
  insert and we would lose the record of a real, already-moving withdrawal. Columns encoding our own
  vocabulary (`kind`, `wallet_type`, `provider`, `wallets.status`) are constrained.
- **`NUMERIC` normalises scale.** `0.9688045` is stored and returned as `0.968804500000000000`. The
  value is exact; only string comparison would differ, so amounts are compared numerically and
  rendered trimmed at the API edge. `NUMERIC` comes back from `pg` as a string on purpose — parsing
  money into a float before it reaches the ledger is how ledgers lose cents.

A `profiles` row is upserted on first successful `/auth/verify`, since every other table's
`owner_address` references it.

`sessions.id` and `reference_id` guard different failures and neither replaces the other:
`sid` stops a stolen or stale token from being replayed after logout, `reference_id` stops a
retried or double-clicked request from creating a second order. The `UNIQUE (owner_address,
reference_id)` constraints are what make the guarantee real — an application-level "check then
insert" races under concurrent retries. `createWalletIdempotent` and its siblings still catch
`23505` and re-read, because two concurrent retries can both miss the pre-check and the constraint
is the only thing that actually serialises them.

`withdrawals` carries a partial index on in-flight statuses, which is what the reconciliation
poller reads: terminal rows are never re-read. `updated_at` is maintained by a trigger rather than
by every caller remembering to set it.

`ramp_orders` is a record of what the user did, not a source of truth — Gaian is authoritative,
and `GET /ramp/orders/:id` refreshes from upstream. The feed does not: a page of twenty would be
twenty vendor calls, and finding an order is not watching one.

---

## 7. Verified integration behaviour

These were established by live testing, not from docs, and several contradict the published
documentation. They are recorded so nobody re-derives them.

### Fystack

- Sandbox base URL: `https://api.enterprise-sandbox.fystack.io/api/v1`.
- HMAC: `ACCESS-API-KEY` / `ACCESS-TIMESTAMP` / `ACCESS-SIGN`, where
  `canonical = "method=&path=&timestamp=&body="`, then `base64(hex(HMAC-SHA256))`.
- **The query string is not part of the canonical string**, and signatures are single-use. Two
  calls to the same path within the same second collide and fail with `401 code 2415 "Request
  signature already used"`. Every request needs a distinct timestamp; retry on `2415`. Note that
  `2415` is a generic auth code — it is also returned as `"access token required"` for routes
  expecting a user session rather than an API key — so branch on the message, not the code.
- Wallet creation is **asynchronous**: `POST /wallets` returns `pending`, and every other wallet
  endpoint returns `404 code 2417` until `GET /wallets/creation-status/:id` reports `success`.
- Stellar deposit address: `GET /wallets/:id/deposit-address?address_type=stellar`.
- USDC trustline: `PUT /wallets/:id/asset/:asset_id`. Fystack then signs the `change_trust`
  itself and pays the fee — it holds real signing authority over the account.
- **Fystack does not fund Stellar accounts.** A new address does not exist on-chain until
  someone sends XLM (≈1 XLM base reserve + 0.5 per trustline). Budget for this in onboarding.
- USDC on Stellar testnet: 7 decimals, `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.
- Withdrawals: `POST /wallets/:id/request-withdrawal` returns
  `{ auto_approved, approval_bypassed_by_policy, withdrawal }`. Verified on a 1 XLM Stellar
  withdrawal: `auto_approved: false`, `approval_bypassed_by_policy: false`,
  `status: PENDING_APPROVAL`, and one `withdrawal_approvals` row per required approver, each
  carrying a distinct `user_id`. Approval is per workspace member, not per integration.
- **Approval cannot be performed with an API key.** The approve/reject endpoints accept dashboard
  sessions only, and approving needs a fresh 2FA code — deliberately, "so an integration cannot
  approve its own orders". See D8 for the consequence.
- Dust guard: a withdrawal worth less than $0.001 is rejected with `400 code 2408`.
- `ACCESS-TIMESTAMP` is in **seconds**. Milliseconds return `401`, which reads exactly like a bad
  key and cost me a debugging cycle.
- `GET /wallets/:id/balances` returns a flat array — `symbol`, `asset_id`, `network_code`,
  `available_balance` sit at the top level, not nested under `asset`.
- Withdrawal lifecycle, verified with a policy bypass in place:
  - `POST …/request-withdrawal` returns `status: "PENDING_APPROVAL"` **even when it bypassed
    approval** — alongside `auto_approved: true` and `approval_bypassed_by_policy: true`.
  - It then moves `EXECUTED → SUCCESS` in about ten seconds with no human involved.
  - The creation response's `status` is therefore not a usable signal. Branch on the two booleans,
    then poll.
  - `withdrawal_approvals` still contains one row with `status: "APPROVED"` on a bypassed
    withdrawal, so the presence of approvals does not imply a person acted.
  - The on-chain hash lives at `withdrawal.transaction.tx_hash` — there is no
    `withdrawal.tx_hash`. The nested `transaction` also carries `block_number`, `tx_fee` and
    `status: "confirmed"`.
  - `request_origin` gives attribution for audit: `{ kind: "api_key", label: "tradingbot",
    ref: "sha256:…" }`.
  - An API key is a principal with a username (`creator.username`) but **no role**, which is why a
    rule keyed on `principal.role` silently never matches it.
- What the API can and cannot configure (checked against the OpenAPI schema, not the prose docs):

  | Setting | Via API? |
  | - | - |
  | Wallet creation — `name`, `wallet_type`, `wallet_purpose`, `sweep_task_id`, `network_ids`, `gas_sponsorship_enabled` | **yes** |
  | Co-signed wallet — `wallet_type: hd_mpc`, co-signed with a **server cosigner** so Fystack cannot sign alone | **yes**, but needs a paired server cosigner and an HD master created in the dashboard; the cosigner must be online at creation |
  | Policies — `ALLOW`/`DENY` rules, conditions, wallet attachment | **yes**, full CRUD, plus `GET /policy/schema` to discover condition fields and `POST .../rules/validate` |
  | Approval Group — the named N-of-M member set | **no** — dashboard only |
  | Wallet `threshold` / Auto-Approval Limit | **no** — `threshold` is read-only on the returned `Wallet`; `auto_approval` appears nowhere in the spec |

  `PolicyCreateRequest` **requires** an `approval_group_id`, so a group must already exist before a
  policy can be created. Practical consequence: one portal step per workspace to create the
  Approval Group, after which every rule can be driven from our API. Budget for that step in the
  demo setup rather than assuming it can be scripted.
- Policy facts, verified against the live API:
  - `GET /policy/schema` returns `200` and lists `withdrawal.create` with
    `principal.initiator_type ∈ {user, api_key}`, plus `withdrawal.*` and `wallet.*` fields.
  - Condition prefix is `withdrawal.` — `resource.value_usd` is rejected with `400 code 2408`,
    while `withdrawal.value_usd > 10000` validates.
  - `POST /workspaces/:id/policies/rules/validate` takes a **single flat rule object**, not
    `{rules: [...]}`; a valid `ALLOW` rule returns `{"valid": true}`.
  - `approval_group_id` must be a real UUIDv4 — an all-zero UUID is rejected as `uuid4`. No
    endpoint lists or creates approval groups, so this id has to come from the dashboard.
  - `Allow` bypasses approval and `Deny` always wins, so a single over-broad `ALLOW` rule is the
    fastest way to accidentally disarm the workspace. Scope every rule tightly.
- Policy lifecycle, verified end to end:
  - A policy only applies to the wallets in its `wallet_ids`. An active policy with
    `wallet_ids: []` is inert.
  - **Every mutation is approval-gated.** `PUT /policies/:id/wallets` returns `200` with
    `status: pending_approval` and leaves `wallet_ids` unchanged until the group signs. Same for
    create and rule edits (`POST /policies` → `pending_approval` with an `approval_request_id`).
  - `GET /policies/:id` reports `status: active | pending`; only `active` policies are evaluated,
    and pending ones are not loaded by the evaluator at all.
  - Default group is `Default Approval Group`, `threshold: 1`, `is_default: true` — so one
    signature clears each change.
- Condition field semantics that bite:
  - `principal.initiator_type` is `user` for a web session and `api_key` for an API key.
  - `principal.api_key_id` is **empty for web sessions**, so always pair it with `initiator_type`.
  - `principal.role` is a *web session's* workspace role. A rule keyed on it never matches an
    API-key withdrawal.
  - Fystack's own documented bypass recipe:
    `principal.initiator_type == "api_key" && principal.api_key_id in ["<id>"] && withdrawal.value_usd < 1000`.
  - `withdrawal.amount` is in **whole units of the asset**, not USD. `withdrawal.value_usd` is the
    USD figure. A cap written as `withdrawal.amount <= 100` means 100 XLM on one wallet and $100 of
    USDC on another, so it is not a uniform risk limit. Use `value_usd` for a money cap.
  - `workspace.initiator_projected_outflow_24h` gives a rolling 24h outflow cap — the cleanest
    primitive for agent spending limits.
- `hd_mpc` is the strongest custody story available to us and it is API-creatable: the key share
  held by the server cosigner means Fystack alone cannot move funds. Worth using for joint
  accounts, where "neither the vendor nor one member can move money unilaterally" is exactly the
  claim we want to make.
- Web3 signing is disabled per wallet by default (`403 code 2414`); it is a dashboard toggle.

### Gaian

- Sandbox base URL: `https://sandbox.gaian.network`, routes under `/api/v2`.
- HMAC: `X-Gaian-Key` / `X-Gaian-Signature` / `X-Gaian-Timestamp` / `X-Request-ID`, where
  `message = apiKey + method + path + query + canonicalBody + timestamp` and the signature is
  base64url **with padding kept**. `canonicalBody` is top-level keys sorted, compact JSON.
- Requests must send a browser-like `User-Agent`; otherwise Cloudflare answers `403 code 1010`.
- A **production** key used against sandbox produces `500`, not the documented `401` — the
  gateway throws on key-lookup miss. Do not read a 500 here as an outage.
- `X-Request-ID` is documented as optional. We always send it and never tested omitting it, so
  "required in practice" is unverified — treat it as required by convention.

### Gaian, payout side

Probed against the same sandbox that serves the on-ramp. The direction changes the answer more than
the docs suggest.

- **`quoteDirect` works in sandbox; `listBanks` does not.** A PH payout quotes normally (10,000 PHP →
  158.2159 USDC, rate 63.5840) while `GET /bank/list` answers `502` for VN and PH alike. Gaian
  documents both as production-only, so only the quote is actually usable here.
- **`verifyAccount` is stubbed.** Any account number — including `0000000000` — returns
  `valid: true` and the same canned name (`TRAN MINH QUANG`) that a real VN account returned. The
  sandbox cannot reject an account, so nothing in this flow can depend on it doing so.
- **A payout quote carries a payout block, not a QR.** `qrInfo` comes back as
  `{ country, bankBin, accountNumber, beneficiaryName, encodedString: "" }`. The beneficiary name is
  the vendor's and is the one the transfer is made against, which is why the API stores it and does
  not accept a caller-supplied name.
- **The floor is denominated in USD.** A 1 PHP quote is refused with
  `Amount must be greater than $0.7` — the check is on `settlementBaseUsd`, not on the local amount.
- **A quote is single-use and says so.** Consuming it twice is
  `409 order already submitted for this quote`, which surfaces as `VENDOR_CONFLICT` rather than as a
  duplicate order.
- **Corridor permission is per identity.** A PH identity is refused a VN payout with
  `403 KYC verification is required for transactions in VN`; a VN identity is refused the same
  request with `403 Payments are not permitted for your nationality in VN`. Neither means the
  sandbox lacks VN — it means this identity may not use it. PH is the corridor verified end to end.

### Open items

1. **Cavos is untested.** It carries social login; the key in `.env` is unverified.
2. **Can Fystack sign Stellar transactions?** Web3 signing is EVM/TRON in the docs, but the docs
   have been wrong about Stellar before. A probe exists at `scripts/fystack_signing_probe.mjs`;
   it is blocked until Web3 Signing is enabled on a wallet. The answer decides whether agent
   wallets are MPC or plain keypairs.
3. **"Have these two transacted before?"** needs an index of past transfers. Cheapest correct
   answer is a query per pair against Horizon; if that proves slow, a small transfers table
   filled from Fystack webhooks.
4. ~~**Sandbox KYC**~~ — resolved. `submitKyc` auto-approves synthetic data in sandbox and all
   markets flip to `APPROVED` as a consequence, so no KYC mock is needed. The remaining ramp gap is
   the settlement leg (§4.4), not KYC.

---

## 8. Security

- Secrets only in server env; never in the client bundle, never in logs, never in error bodies.
- `.env` is gitignored; `.env.example` documents names with empty values.
- All vendor calls are server-side and over TLS.
- Nonces single-use and expiring; JWTs short-lived.
- Every mutating route re-derives ownership from `jwt.sub`; no client-supplied owner field is
  trusted.
- `avatar_url` is validated and stored, never fetched — no SSRF.
- Rate limits per address on auth and provisioning to blunt enumeration and wallet-spam.
- Vendor error payloads are logged with a request id and mapped to stable codes for clients.

---

## 9. Non-goals for v1

Balance caching or indexing; any custom contract; enforcing spending rules in this service;
handling KYC documents; implementing privacy; custodianing agent keys; multi-tenant
administration; webhook ingestion from Fystack.

---

## 10. Configuration

```
# Gaian (sandbox pair; a production key on sandbox returns 500)
GAIAN_API_KEY=
GAIAN_SECRET_KEY=
GAIAN_ENVIRONMENT=sandbox          # selects the base URL below
GAIAN_BASE_URL_SANDBOX=https://sandbox.gaian.network
GAIAN_BASE_URL_PRODUCTION=https://api.gaian.network

# Fystack (HMAC, sandbox)
FYSTACK_API_KEY=
FYSTACK_API_SECRET=
FYSTACK_WORKSPACE_ID=
FYSTACK_BASE_URL=https://api.enterprise-sandbox.fystack.io/api/v1

DATABASE_URL=

# Auth
AUTH_DOMAIN=              # must match the origin the client is served from
JWT_SECRET=               # 32+ chars; rotating it invalidates all tokens
AUTH_ISSUER=aether-rails
AUTH_TOKEN_TTL_SECONDS=900
AUTH_SESSION_TTL_SECONDS=604800
AUTH_NONCE_TTL_SECONDS=300

# HTTP
CORS_ORIGINS=             # comma-separated; defaults to AUTH_DOMAIN
TRUST_PROXY=loopback      # hop count, 'loopback', or 'false'

# Ramp
RAMP_KYC_CALLBACK_URL=    # browser redirect after the hosted Didit session
```

Fystack takes one explicit base URL rather than an environment switch: only the sandbox host is
known to work, and inventing a production URL that nothing has exercised would be worse than
requiring the operator to supply one. Every other key is read at boot, and a missing one fails the
process with the full list instead of one at a time.

---

## 11. Running it

```bash
npm install
npm run db:migrate            # apply migrations to Neon
npm run dev                   # API on :3001 (PORT overrides)

npm run typecheck
npm run auth:smoke            # nonce -> signature -> session -> refresh -> logout
npm run profiles:smoke        # username rules, uniqueness, avatar urls
npm run ramp:smoke            # KYC gate, quote, order, verify; live Gaian sandbox
npm run offramp:smoke         # payout quote, order, XDR, refusals; live Gaian sandbox
npm run stellar:payer         # create/fund the payer account, add a USDC trustline
npm run paid:leg              # pay one order for real and watch it complete (manual, spends USDC)
npm run wallets:smoke         # provision, withdraw, replay; live Fystack testnet
npm run smoke:integrations    # live Fystack + Gaian checks
npm run db:smoke              # live schema + constraint checks
npm run smoke:gaian           # Gaian auth + parseQr
python3 scripts/fystack_smoke.py                        # Fystack auth + Stellar address
node --env-file=.env scripts/fystack_signing_probe.mjs  # Stellar signing probe
```

Scripts read `.env` if it exists and the environment otherwise, so the same
command works on a machine with a filled-in file and on a runner that injects
the variables directly.

### 11.1 CI

`.github/workflows/ci.yml` runs two jobs on every push and pull request.

**Offline**, on a Postgres 16 service container: typecheck, `db:migrate` against
an empty database, then `db:smoke`, `auth:smoke` and `profiles:smoke`. Those
three build the app, which constructs the vendor clients, but never call them —
so placeholder credentials satisfy the loader and the job needs no account. It
runs the migration path from zero, which is the one thing a developer machine
with an existing database never exercises.

**Live**, gated on sandbox credentials being present: `smoke:integrations`,
`ramp:smoke`, `offramp:smoke` and `wallets:smoke`. Without them the steps are
skipped, not failed, because a fork cannot hold the credentials and a red build
there would hide the offline result. The skip is visible as `skipped` per step,
so a green run does not claim the live suites passed.

The database URL in CI carries `sslmode=disable`: the service container has no
TLS, and `src/db/client.ts` reads libpq's `sslmode` for exactly that case. Every
other URL, including every hosted one, keeps TLS on.

---

## 12. Review questions

1. ~~Ramp settlement needs a wallet that can sign Gaian's XDR.~~ **Answered:** settled by the
   wallet-link work. Gaian builds every deposit from the caller's own address and the first linked
   wallet stays primary forever, so the ramp is self-custody-only by construction. Fystack wallets
   cannot sign an XDR or a memo and are refused as a link target (`400 ADDRESS_NOT_SELF_CUSTODIED`)
   rather than discovered at the first order.
2. Agents as separate Fystack wallets means ~1.5 XLM of reserve per agent, plus a manual portal
   step to set each wallet's Auto-Approval Limit. Acceptable for the demo, or should agents share
   one wallet under a single limit?
3. Should joint accounts use `hd_mpc` co-signed wallets (server cosigner, Fystack cannot sign
   alone)? It is the strongest custody claim we can make and it is API-creatable, but it adds a
   cosigner to operate and to keep online during wallet creation.
4. Is "transacted before" allowed to be a Horizon query at request time, or does it need to be
   a materialised table?
5. Do we want `GET /wallets` to return balances (server-side Horizon read) for convenience, or
   keep the backend strictly out of balance reads? D2 says keep it out; happy to revisit.
6. Should `reference_id` be required on `/ramp/quote` too? A quote is read-only and costs nothing,
   but a double-submitted quote could still confuse the UI's order flow.
7. **Must a payout account be verified before a quote?** Nothing enforces it: `verifyAccount` and
   `sellQuote` are separate calls, and the sandbox cannot reject an account anyway, so a required
   ordering would be untestable here. Production is where the answer matters — if an unverified
   account can be quoted, a payout can be addressed to a typo.
8. **What does the first allow rule cover?** Answered for the demo: `Spikey` carries
   `principal.api_key_id in ["30e9066c-…"] && withdrawal.amount <= 100`, is attached to the wallet,
   and was verified to bypass approval end to end. Because `withdrawal.amount` is in asset units,
   re-express the cap as `withdrawal.value_usd` before it governs more than one asset. Still open:
   whether recipients must be allowlisted.

---

## 13. Integration layer

The provider boundary is code now, in `src/integrations/`. Nothing above it touches a vendor SDK,
signs a request, or parses a provider payload.

| File | Responsibility |
| - | - |
| `config.ts` | Reads and validates every env var at boot, listing all missing keys in one error |
| `errors.ts` | `IntegrationError` normalises Fystack numeric codes and Gaian string codes into one shape with a `retryable` flag |
| `http.ts` | `fetch` with browser UA (Cloudflare `1010`), timeouts, bounded retries that rebuild the request per attempt |
| `fystack.ts` | HMAC-signed client: balances, deposit addresses, withdrawals, policies |
| `gaian.ts` | SDK adapter, deposit-XDR decoder, deposit verification |
| `index.ts` | `createIntegrations()` factory plus the public types |

Invariants worth keeping:

- **Signatures are rebuilt per attempt.** `send()` takes a builder rather than a prepared request,
  because Fystack signatures are single-use and timestamped. A replayed body fails authentication
  instead of repeating the action.
- **Timestamps increase monotonically.** Two calls inside the same second would collide on replay
  detection, so the client increments rather than reading the clock twice.
- **POSTs are never retried here.** Only GETs get retries. A withdrawal retry belongs to the API
  layer, reusing the same `Idempotency-Key`.
- **`policyBypassed` is the signal, not `status`.** `requestWithdrawal` flattens the two booleans
  because the creation response says `PENDING_APPROVAL` even when the policy cleared it.
- **Deposits are verified before they are offered.** `placeOrder` decodes the XDR and asserts
  destination, amount, asset and memo against the gateway's own response, throwing
  `DEPOSIT_MISMATCH` otherwise. We never ask a user to sign a transaction we have not checked.
- **Text memos decode from bytes.** `fromXDR` returns a `Uint8Array`, so a naive `String()` yields
  `"50,50,102,…"` and every deposit check fails. Caught by the smoke test.
- **Query strings are never signed.** The URL carries `?limit=50`, the canonical string carries only
  the path. Signing the query returns `401 Invalid access sign` — verified against all four
  variants (bare path, path with query, percent-encoded query, trailing `?`); only the bare path
  authenticates. Every query param goes through `CallOptions.query`, never string-concatenated into
  the path.
- **Wallet metadata is not readable with an API key.** `GET /wallets/{id}` answers `401` code
  `2415 access token required` — it is bearer-session only. `GET /workspaces/{id}/wallets` does
  authenticate but returns `[]`, even with `include_disabled=true`, while
  `GET /workspaces/{id}/balances` reports `total_wallet_count: 1` for the same wallet. So Fystack
  cannot enumerate our wallets and Postgres must be the registry: capture `wallet_id` when
  provisioning and never rediscover it. `POST /wallets` *does* accept API-key auth, so agent
  sub-wallets remain provisionable — creation is asynchronous, so it is a create-then-poll against
  `/wallets/creation-status/{walletId}`.
- **The readable wallet surface is narrow and verified:** `GET /wallets/{id}/balances`,
  `GET /wallets/{id}/deposit-address` (needs `asset_id` or `address_type`, else `400` code `2408`),
  `GET /workspaces/{id}/balances` (needs `symbol`), and `GET /workspaces/{id}/stats`.

Verification: `npm run typecheck` and `npm run smoke:integrations` (`-- --order` exercises a live
`placeOrder`). Last run passed everything — balances, policies, XDR decode, user lookup, quote
`20,000 VND → 0.9688045 USDC`, eight markets `APPROVED`, and a live order whose decoded deposit
matched destination, amount and memo.

---

## 14. Database layer

Postgres on Neon, under `src/db/`, with no ORM. The money paths depend on `ON CONFLICT`,
`RETURNING` and named constraints exactly as written; a query builder would hide the constraint
that actually makes idempotency correct.

| File | Responsibility |
| - | - |
| `config.ts` | `DATABASE_URL` presence check at boot |
| `client.ts` | Pool, `query` / `one` / `transaction`, TLS configured explicitly |
| `migrate.ts` | Applies `migrations/*.sql` once each, in order, transactionally |
| `errors.ts` | `IdempotencyConflictError`, request hashing, `23505`/`23514`/`23503` predicates |
| `repositories/*` | One module per aggregate; every owner-scoped read takes `ownerAddress` |
| `types.ts` | Row shapes; `NUMERIC` stays a string |

Invariants worth keeping:

- **Idempotency is enforced by the constraint, not by the check.** Each create does a pre-check for
  the fast path, then catches `23505` on `(owner_address, reference_id)` and re-reads. Two concurrent
  retries both miss the pre-check; only the constraint serialises them.
- **Replay versus reuse is decided by the request hash.** Same key and same hash returns the stored
  row; same key with a different hash throws `IdempotencyConflictError`, which becomes `409`.
- **Owner scoping lives in the query.** `findWalletForOwner(db, id, ownerAddress)` is the only way a
  wallet id resolves, so an id cannot cross owners even if a handler forgets to check.
- **Reconciliation never erases what it learns.** `updateWithdrawalFromProvider` uses `COALESCE` for
  `tx_hash` and `error_reason`, because a later poll routinely has no hash after an earlier one did.
- **Migrations are transactional per file**, so a half-applied file can never be recorded as done.
- **`NUMERIC` is read as a string.** Converting money to a JS number before it reaches the ledger is
  how precision disappears.

Verification: `npm run db:smoke` runs seventeen checks against the live database — table presence,
trigger behaviour, replay and conflict idempotency, owner scoping, `COALESCE` reconciliation,
38-digit precision, in-flight filtering, ramp and session round trips, webhook deduplication, three
rejection cases (zero amount, duplicate chain address, username charset), and `CASCADE` cleanup.

---

## 15. Auth layer

`src/auth/` holds the domain logic, `src/http/` the transport. Routes call the service; the service
only knows the database.

| File | Responsibility |
| - | - |
| `auth/message.ts` | The exact sign-in text, plus second-truncation so it survives `timestamptz` |
| `auth/signature.ts` | SEP-53 and Cavos-prefix verification, ed25519-only address check |
| `stellar/signers.ts` | Is this key authorized on that account? Horizon lookup, fails closed |
| `auth/jwt.ts` | HS256 sign and verify, with `allowExpired` for refresh and logout |
| `auth/service.ts` | nonce to signature to session, refresh, logout, authenticate |
| `auth/config.ts` | `AUTH_DOMAIN` and `JWT_SECRET` validation at boot |
| `http/app.ts` | Fastify instance, error envelope, 404 shape |
| `http/routes/auth.ts` | The five routes and their rate limits |
| `http/errors.ts` | `AppError` and `ValidationError`, mapped to `{ error: { code, message } }` |
| `http/config.ts` | CORS allowlist and proxy trust, parsed from env |

Invariants worth keeping:

- **The server issues the signed text.** The client signs the `message` returned by `/auth/nonce`;
  the server compares against the stored bytes. A client that composes its own message fails.
- **A nonce dies only after a valid signature.** Failed attempts leave it usable, so nobody can lock
  an account out by requesting nonces for it and posting garbage.
- **Every authenticated request re-reads its session.** That is one query per request, and it is
  what makes `POST /auth/logout` take effect immediately instead of at token expiry.
- **The token is not the session.** `sub` and `sid` must agree with the session row, so a token
  minted for one address cannot act on another's session.
- **Rate limits are per instance.** `http/rate-limit.ts` counts in process memory; more than one
  replica needs a shared store before the limit means anything globally.
- **Errors are mapped in one place.** The app-level handler translates `AppError`, `AuthError`,
  `WalletError` and `IdempotencyConflictError`; routes throw and never hand-build a failure
  response. Anything else becomes a logged `500` with the vendor text stripped.
- **CORS is an allowlist.** An empty `CORS_ORIGINS` disables cross-origin access rather than falling
  back to `*`, and it defaults to `AUTH_DOMAIN`, which is the client origin by definition.
- **Proxy trust is explicit.** `TRUST_PROXY` defaults to `loopback`. `true` trusts every hop, which
  lets a direct caller forge `X-Forwarded-For` — the exact header per-IP limits key on.

Verification: `npm run auth:smoke` runs sixteen checks over the real routes with real signatures —
an allowed CORS preflight, an unlisted origin refused, an idempotency conflict as `409` rather than
`500`, domain binding in the message, malformed address as `400`, a wrong-key signature rejected
without burning the nonce, replay refused, token resolution, missing and garbage tokens, refresh
reusing the session, an expired token refused but refreshable, logout revocation, expired nonce,
expired session, and per-address rate limiting.

---

## 16. Wallet layer

`src/wallets/` owns the rules; `src/http/routes/wallets.ts` only parses and authorises.

| File | Role |
| - | - |
| `wallets/errors.ts` | `WalletError` with a status per code, mapped once in the app handler |
| `wallets/values.ts` | amount parsing, Stellar address check, vendor status normalisation |
| `wallets/service.ts` | provision, list, withdraw, read; the only place that calls Fystack |

Invariants worth keeping:

- **The row is written before the vendor is called.** `(owner_address, reference_id)` is the
  lock: a concurrent retry loses the unique constraint and replays the winner instead of
  provisioning a second wallet or sending a second payout. This is why provisioning reserves with
  a null provider id rather than calling Fystack first.
- **A wallet reservation is released on failure; a withdrawal reservation never is.** A failed
  provision created nothing, so deleting the row lets the caller retry with the same key. A
  withdrawal that died in flight may already be queued at Fystack, so the row becomes `FAILED` and
  the key stays spent — a retry needs a new key, which is a decision rather than a double-send.
- **The vendor key is derived, never forwarded.** Fystack accepts only UUID idempotency keys, so
  `vendorIdempotencyKey(owner, key)` hashes them into a name-based UUID. Same caller and key,
  same UUID, one withdrawal.
- **Creation is asynchronous, so pending is a real state.** `POST /wallets/provision` returns
  before the address exists; a 15-second poller asks `creation-status` and fills it in. A wallet
  that is not `ready` refuses withdrawals with `409 WALLET_PENDING` rather than guessing.
- **A read of an in-flight withdrawal refreshes it.** `GET /wallets/:id/withdrawals/:wid` polls
  Fystack only while the row is `SUBMITTING`, `PENDING_APPROVAL` or `PROCESSING`, and a failed
  poll returns the last known state instead of an error. A settled row is never re-read.
- **Statuses are ours, not the vendor's.** `APPROVED` and `EXECUTED` both mean `PROCESSING` here;
  `CANCELLED` means `FAILED`. Unknown vendor states stay in flight rather than being declared
  final.

Verification: `npm run wallets:smoke` runs seventeen checks against live Fystack testnet — an
anonymous caller refused, a missing `Idempotency-Key` refused, an unknown `walletType` refused,
provisioning, replay under the same key, `409` on the same key with a different body, a real
wallet becoming `ready` with a Stellar address, the list scoped to the caller, a withdrawal
without a key refused, a pending wallet refused, four malformed amounts refused before the vendor
is called, a non-Stellar recipient refused, unknown and malformed wallet ids as `404`, a real
refusal recorded as `FAILED`, the spent key replaying that same row instead of paying twice, the
withdrawal read back by id, and a withdrawal refused through another wallet id.

The fixture keypair is fixed on purpose so repeated runs replay one wallet instead of provisioning
a new one at Fystack each time; `--clean` removes the fixture rows. The fixture wallet holds no
balance, so the smoke proves the refusal path end to end but cannot prove `SUCCESS` — that needs a
funded testnet wallet.

---

## 17. Profile layer

| File | Role |
| - | - |
| `profiles/values.ts` | username pattern, reserved list, avatar URL rule |
| `profiles/service.ts` | read by address, read by username, update |
| `http/routes/profiles.ts` | parses `username`/`avatarUrl`, distinguishes absent from `null` |

Invariants worth keeping:

- **Uniqueness is enforced by the constraint, not by a pre-check.** The service updates and
  translates `23505` into `409 USERNAME_UNAVAILABLE`. A `SELECT` first would still leave the race
  between the check and the write, so the check would only add a query and a false sense of safety.
- **Absent and `null` are different.** `{}` leaves the profile alone; `{"username": null}` releases
  the name for someone else. Collapsing them would make clearing a name impossible without also
  clearing the avatar.
- **`avatar_url` is data, never a request.** Only the `https:` scheme is enforced, plus a 512
  character cap. Nothing server-side ever fetches it, so there is no SSRF surface — but
  `javascript:` and `data:` values would be executed by a browser that rendered them.
- **The lookup limit is per IP, the write limit is per address.** Enumeration is an anonymous
  caller's game, so it is bounded by source address; writing is always authenticated, so it is
  bounded by owner.
- **One serializer.** `GET /me`, `PUT /profiles/me` and `GET /profiles/:username` all return the
  same `ProfileView`. Three copies of the same mapping drift, and the first thing to drift is
  whether the address is included.

Verification: `npm run profiles:smoke` runs fourteen checks — anonymous read and write refused, a
new profile starting empty, an uppercase name folded, lookup in either case, five malformed names
as `404`, five malformed names as `400` with the field named, four reserved names refused, a
second caller refused a claimed name, the failed claim leaving the other profile untouched,
re-saving your own name accepted, six unacceptable avatar URLs refused, an `https` URL stored,
`null` clearing while absence preserves, and releasing a name freeing it for the second caller.

---

## 18. Ramp layer (users and KYC)

| File | Role |
| - | - |
| `ramp/config.ts` | the Didit return URL, and the rule that it must be a browser route |
| `ramp/values.ts` | terminal KYC states, the 5-second refresh window, the UUID guard |
| `ramp/service.ts` | ensure user, read status, mint link, list markets |
| `http/routes/ramp.ts` | authorises, rate-limits, returns |

Invariants worth keeping:

- **One Gaian user per address, and it is always wallet-linked.** `ensureUserForWallet` links the
  address when it creates the user, because an unlinked Gaian user can be created but can never
  quote — a state we could only leave behind, never use. If the link fails because another caller
  got there first, the existing user is adopted instead of orphaning a second one.
- **The local row is a cache, Gaian is the truth.** `kyc_status` is only ever written from a vendor
  reading, and a non-terminal status is re-read once it is older than five seconds. Terminal
  statuses are never re-read: `APPROVED` does not become un-approved.
- **KYC links are minted, never stored.** A Didit session is time-limited, so caching one would
  hand users an expired link; the status endpoint deliberately does not return one.
- **A malformed id is a 404, not a 500.** Path ids land in a `uuid` column, and Postgres raises a
  type error for `not-a-uuid` — which would surface as a server fault for what is a missing
  resource. The service rejects it before the query.
- **Polling is bounded on both sides.** The client may poll; the service serves readings younger
  than 5 seconds from its own row, so the vendor sees at most one call per user per 5 seconds.

Verification: the KYC half of `npm run ramp:smoke` is eleven checks against the live sandbox — four anonymous
refusals, a new user starting unverified, a replay returning the same vendor user, two rapid reads
sharing one `updatedAt` (the cache), markets reporting all eight not-approved, a Didit session URL,
a stranger getting `404` for both read and link, a malformed id returning `404`, approval arriving
by polling, and all eight markets flipping to `APPROVED` afterwards. The smoke stands in for the
browser leg with the vendor's direct-submission endpoint, since the hosted Didit screen cannot be
driven headlessly; approval still has to arrive through the poll, which is the part under test.

### 18.1 Quotes and orders

| File | Role |
| - | - |
| `db/migrations/004_ramp_quotes.sql` | the quote record |
| `db/migrations/005_ramp_wallets.sql` | nonce purpose, and vendor identity no longer unique |
| `db/repositories/ramp.ts` | quote insert/read, order insert with idempotency, status updates |
| `ramp/service.ts` | `quote`, `placeOrder`, `verify`, `order` |

The order leg is `quote → order → sign → verify → poll`, and each step exists because the vendor
needs it, not because the API wanted symmetry:

- **A quote is stored, not just returned.** It is the only record of the fiat side — `placeOrder`
  answers with settlement only, while `ramp_orders.fiat_amount` is `NOT NULL` — and storing it is
  what lets the order route prove the quote is the caller's. A quote id in a request body is not
  a capability.
- **The order route is the only ramp route carrying `Idempotency-Key`,** because it is the only
  one with a side effect the user then has to pay for. The replay check runs before the vendor
  call: Gaian has no idempotency, and a quote can only be placed once, so a retry that reached the
  vendor would fail with `order already submitted for this quote` instead of returning the order
  the user already has.
- **`verify` never trusts a 200.** Gaian answers `200` for a failed verification, so `verified`
  decides whether the hash is recorded and a fresh status read decides the order. The smoke proves
  this with a bogus 64-hex hash: `200`, `verified: false`.
- **The XDR is returned, not rebuilt.** The browser signs the exact envelope the vendor produced;
  re-encoding the decoded fields would change the bytes and invalidate the sequence number the
  vendor expects. `decodeDepositTransaction` is used to *check* the envelope — source is the
  caller, destination is the deposit address, memo and amount match — and that check runs on every
  `placeOrder`, so a vendor bug cannot quietly redirect a payment.

Settlement still cannot come from a Fystack wallet: Gaian returns an unsigned XDR with a memo, and
Fystack cannot sign an XDR or attach a memo. The payer is the address linked at user creation,
which is the caller's own wallet, so the constraint holds by construction rather than by a check.

Verification: `npm run ramp:smoke` is 34 checks. The order half asserts that the payer account is
activated first (friendbot, then a Horizon read), that a quote prices the VietQR in VND and settles
in USDC, that the vendor's amount floor arrives as `400 VENDOR_REFUSED` rather than a 500, that an
order needs a key, that another caller cannot spend the quote or read the order, that the returned
envelope pays from the caller to the deposit address for the right amount and memo, that replay
returns the same order and a changed payload conflicts, and that a bogus hash verifies as false.
`ramp:smoke` never pays an order, so it stops at `awaiting_deposit`. The payment itself is proven
separately and deliberately, once, by `npm run paid:leg` — see 18.4 — because it spends real testnet
USDC. What remains unproven on this direction is its own entry point: a QR quote turned into a paid
order. The settlement path underneath is the one 18.4 exercises.

### 18.2 Linking a wallet

`POST /ramp/users/:id/wallet` adds a second Stellar address to the caller's ramp identity. It is
not a settlement-address change, because that is not something the vendor can do: the first wallet
linked to a Gaian user stays primary and every order pays from it. The route's honest contract is
"this address now belongs to your ramp identity", and the response carries `settlementAddress` so a
client cannot mistake the second address for where money moves.

Three things are checked before the vendor is touched, in this order:

- **The address is not one Fystack holds.** Those wallets cannot sign a transaction, so attaching
  one would only produce orders nobody can pay. Refused as `400 ADDRESS_NOT_SELF_CUSTODIED` rather
  than discovered at the first order as a vendor 500.
- **The caller holds the key.** `POST /auth/nonce { address, purpose: 'link-wallet' }` issues a
  challenge, and the route verifies the signature over the exact stored message.
- **The address is not already someone else's.** `409 ADDRESS_ALREADY_LINKED`, checked before the
  link call so the vendor's own `409 wallet address already registed` is never mistaken for a
  duplicate of ours.

The purpose in the challenge is load-bearing. Without it a signature collected to sign in could be
replayed to attach the signer's address to someone else's ramp identity, and the signer would have
signed something that read as a harmless sign-in. `auth_nonces.purpose` binds each nonce to one
intent, and a nonce for another purpose is reported as unknown rather than as a mismatch.

Two consequences worth knowing:

- **`ramp_users.gaian_user_id` is no longer unique.** A second address signing in resolves through
  `getUserByWallet` to the same vendor identity, and needs its own local row because every route
  scopes by `owner_address`. So one person has one vendor identity and several local accounts.
- **KYC follows the person.** The row is seeded with the vendor's status when it is created, so a
  second address starts `APPROVED` instead of `NOT_STARTED`. Without that it would wait out the
  refresh window and tell a verified user to verify again — which is how you get duplicate KYC
  submissions.

The last seven of those checks cover linking: a wrong-key signature is refused, a sign-in
signature is refused when replayed as a link, a Fystack address is refused before any vendor call,
a self-custodied address links and names the settlement address, linking twice is idempotent, an
address belonging to another identity is refused, a linked address inherits the approved KYC
without verifying again, and — after linking — a fresh order still builds its XDR from the original
address. That last one is the guard: if Gaian ever changes which wallet is primary, the check fails
rather than money moving somewhere the client did not expect.

`POST /ramp/users/:id/kyc-link` needs no special handling for a rejected applicant: Didit sessions
are time-limited, so the route mints a fresh one on every call and a second attempt is the same
request as the first. Whether Gaian accepts a new session for a rejected user is unverified — no
rejection has been produced in the sandbox.

### 18.3 Off-ramp

`POST /ramp/sell/quote` is the only new vendor call in the payout direction; everything after it is
the order pipeline from 18.1, because Gaian consumes a bank quote and a QR quote through the same
`placeOrder`. The order records `direction: "off"` and a copy of the payout block, so a client can
say where the money went without joining back to a quote that may have expired.

The payout destination is snapshotted at quote time and copied onto the order. It is deliberately
not re-read at payment time: the order is the record of where funds were sent, and a destination
that could still change after the quote would be a way to redirect a payment after the user had
already agreed to it.

`GET /ramp/banks` exists because a client cannot invent a bank BIN, but in sandbox it can only
report the vendor's `502`. `POST /ramp/payout-accounts/verify` passes the vendor's `valid` flag
through untouched — including `false`, which is a normal answer to a typo and not an error — and in
sandbox that flag is always `true` because the vendor does not validate there.

The seventeen checks in `npm run offramp:smoke` cover the payout path end to end in the PH corridor:
session required, country validated before the vendor is called, account verification shape, the
bank list's mapped failure, a live quote, the USD floor refusal, a corridor refusal for this
identity, the order carrying its payout, the envelope paying USDC from the payer to the vendor for
exactly the quoted amount, idempotent replay, single-use quotes, cross-caller isolation, the stored
direction on read, the feed showing the payout with its bank, paging two payouts one at a time
without repeating either, and a bogus hash verifying as `false`.

### 18.4 The paid leg, observed

`npm run paid:leg` funds a payout and drives it to completion against the real vendor and the real
network. The run on 2026-12-18:

| step | observed |
| --- | --- |
| quote | 1500.00 PHP at 63.5840 → 23.8660669 USDC |
| order | status `1 awaiting_deposit`, memo `0356ff5502c7` |
| envelope | payment of exactly 23.8660669 USDC, payer → vendor |
| submission | ledger 6311001, successful, fee 100 stroops |
| vendor verify | `verified: true`, `verified and dispatched` |
| status | `4 processing` then `10 completed`, terminal |

Balances reconcile independently: the payer fell by 23.8660669 and the vendor rose by the same
amount, read from Horizon rather than from our own rows. The order row carries the hash we
submitted, and `GET /ramp/orders` shows it completed.

The numeric status is the vendor's own (`1`, `4`, `10`); `statusLabel` is what a client should
render. Two facts this pinned that guessing had left open: the vendor accepts a hash through
`verify` and then reports `processing` before `completed`, and the transition takes seconds rather
than blocks, so a client polling every five seconds sees both states.

This costs real testnet USDC per run, so it is manual and outside CI. The on-ramp direction still
has not been exercised — see 18.1 — but it shares this payment and settlement path.

---

## 19. Swaps (XLM to USDC and back)

`src/stellar/swap.ts` is the reference implementation, and the shape the frontend should follow.
Two functions, split so that signing stays with whoever holds the key:

- `quoteSwap(server, { send, receive, sendAmount, slippageBps })` returns the expected output, a
  floor, and the intermediate path.
- `buildSwapTransaction({ account, destination, quote, networkPassphrase })` returns an **unsigned**
  transaction. A script signs it with a keypair; a browser hands it to the wallet.

### 19.1 Quote with path finding, never the order book

`GET /paths/strict-send?source_asset_type=native&source_amount=10&destination_assets=USDC:<issuer>`
answers "what does this actually deliver". Its `destination_amount` is the quote and its `path` is
passed into the transaction unchanged.

The order book is the wrong source. `GET /order_book` reports `price` as counter per base, which
reads as the inverse of what a caller expects when they ask what one XLM buys. Computing a send
amount from it backwards put the transaction's `destMin` above the real fill and the network
rejected it with `op_under_dest_min` — the transaction was built correctly and priced wrongly.

### 19.2 Building and submitting

```ts
const quote = await quoteSwap(server, { send: Asset.native(), receive: USDC, sendAmount: '23' })
const tx = buildSwapTransaction({ account, destination: payer, quote, networkPassphrase: Networks.TESTNET })
tx.sign(keypair)                  // in a browser: the wallet does this
await server.submitTransaction(tx)
```

Requirements, all of which fail loudly rather than silently:

- the destination needs a trustline for the received asset, or the payment has nowhere to land;
- the sender needs the sent asset plus XLM for the fee and the trustline reserve;
- `destMin` must be a **floor** — `applySlippage` rounds down, so a rounding error can never
  promise more than the fill;
- the default slippage is 1% (`slippageBps: 100`). A swap is not a quote to hold: the book moves
  between the quote and the submit, which is exactly what `destMin` is for.

### 19.3 Observed on testnet

`npm run stellar:payer -- --buy 50` bought **51.4999873 USDC for 22.9959301 XLM** (~0.4466 XLM per
USDC) from the testnet book, with a floor of 50.9849874. The account then held 51.4999873 USDC
against a 1,000,000 trustline limit.

### 19.4 For the frontend

The browser needs no server call: path finding, building and submitting are all Horizon. The wallet
supplies the signature, which is the same split the ramp orders already use (server builds the
envelope, wallet signs). What the frontend does need is a Stellar wallet kit — `web/` is currently
Next.js with wagmi/viem, which signs EVM transactions and cannot sign this.

A `POST /swap/quote` route is not built. It would be a thin wrapper over `quoteSwap`, and its value
is caching and rate limiting rather than logic.

### 19.5 The browser engine, built

`web/src/aevum/stellar/swap.ts` now carries the full write path — `quoteSwap`, `buildSwap` and
`submitSwap` — and `useExecuteSwap` calls `submitSwap` rather than building its own envelope, so the
hook, the page and `npm run swap:smoke` run one implementation. Two corrections came with it: the
best route is chosen by comparing stroops rather than floats, and the fill is read back from
`/transactions/{hash}/operations` rather than inferred from a balance delta (the delta is short by
the fee whenever XLM is the asset received).

`npm run swap:smoke` on testnet, seven checks, all passing:

- 10 XLM → **22.2944504 USDC**, floor 22.0715058, hash `9ee12af3…`, ledger 6315015;
- 5 USDC → **43.2504226 XLM**, floor 42.8179183, hash `3ff5e7e4…`, ledger 6315016;
- AQUA (verified on mainnet, absent here) → `no path`; a fresh account → `no trustline for USDC`
  before any signature; a floor above the market → `op_under_dest_min` and "the price moved past
  your minimum — quote again"; XLM for XLM → refused locally.

The two directions print rates ~19x apart, which is the testnet book being stale rather than the
engine being wrong: `strict-send` is consuming resting offers on both sides of an uncleared book. A
swap screen has to show the rate and the USD value of both legs, or this looks like a bug.

### 19.6 The widget, clicked through

`/swap` renders the quote while signed out, so the first thing a visitor sees is a real rate rather
than a sign-in wall. Signed in, the flow was driven through the browser on testnet (with a temporary
local signer, deleted before the commit):

- 100 XLM quoted **222.8560147 USDC** at 2.22856, floor 220.6274545, one hop;
- clicking Swap produced `6be9b3dec21e…`, ledger 6315121, `successful: true`, fee charged 100 stroops,
  one `path_payment_strict_send` from the account to itself for 100.0000000 → 222.8560147;
- balances moved exactly: −100.00081 XLM (amount plus fee), +222.8560147 USDC, with no page reload.

The states that were exercised and now hold: signed-out quoting, flip, insufficient funds, an
unverified issuer found through search (twenty-five testnet impostors of AQUA; the banner names the
code and the swap is still allowed), a missing trustline ("Add AQUA trustline" → real trustline →
"No market for this pair"), and the receipt with its explorer link. `MAX` now keeps two fees of
headroom, because a MAX that leaves exactly the reserve strands the account: the payer spent down to
1.5 XLM this way and could not pay a fee until it was funded again.

### 19.7 Swaps in the activity feed

The feed used to describe a swap as "To yourself", with the received amount only. `history.ts` now
keeps both legs and marks the entry, so the row reads **Swapped XLM → USDC**, note "Sent 100.00 XLM",
amount `+222.8560147 USDC`, with the swap glyph and the explorer link. Cross-asset payments to other
people read as "Sent 5.00 USDC · they got XLM" rather than as a plain send.

Activity gained a **Swaps** filter, and Sent/Received now exclude swaps. The net-flow face of the
balance card had the same bug in a quieter form — it filtered on the entry's asset, so a USDC→XLM sale
counted the XLM it landed and dropped the dollars that left. `usdcFlow` reads the legs instead, and
the check is that the flow total equals the on-chain USDC balance exactly: **22,581.689233** on the
testnet payer.

`npm run swap:smoke` asserts this end to end (check 4 of eight): the transaction it just submitted is
found in `listPayments`, classified `path_payment`, `swap: true`, sent 10.0000000 XLM, received the
ledger's exact USDC fill.
