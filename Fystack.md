# Fystack for a payments and remittance wallet: what to build

The question this answers: we are a payments and remittance product, Fystack is our custody layer,
and the first idea on the table is **shared accounts with roles and approval limits** — parent and
child accounts, allowances, spending caps. What does that take, and what else is worth building on
the same foundation?

Claims marked **[docs]** come from `docs.fystack.io` (read 2026-12-16). Claims marked **[live]** were
established by testing the sandbox API and are carried over from `Backend.md` §7, where the
evidence lives. Anything unmarked is inference and says so.

---

## 1. The one-sentence framing

Fystack is a **custody engine with a policy engine and payout rails attached**. It is not an account
system, and it has no concept of a shared account, a household, a team, or a parent-child
relationship. Those are product objects we build, and Fystack supplies the wallet, the signing
authority, and the hard limits underneath them.

That distinction decides the whole design: **every user-facing approval lives in our app, and every
custody-level limit lives in Fystack.** Getting those two layers confused is how you end up either
with a product nobody can ship or with an API key that can drain the treasury.

---

## 2. Primitives we can stand on

| Primitive | What it gives us | Access |
| - | - | - |
| Wallets — `standard`, `mpc`, `hd_mpc` | one address per sub-account; `standard` is HD-derived, instant, cheap; `hd_mpc` is co-signed so Fystack cannot sign alone | API **[docs]** |
| `wallet_purpose` — `general`, `user`, `gas_tank`, `payment`, `one_time_use` | `user` hides a wallet from the portal, which is what consumer sub-wallets want | API **[docs]** |
| Deposit addresses, balances, asset overview | per-wallet reads; balances are truth only at read time | API **[docs]** |
| Withdrawals + `X-Idempotency-Key` | one key never creates two withdrawals, cached response for 24h | API **[docs]** |
| Workspace transactions | `GET /workspaces/:id/transactions` with direction, status, date, search, `kyt_status` | API **[docs]** |
| Webhooks | `deposit.pending/confirmed`, `withdrawal.pending/executed/confirmed/failed/cancelled/funding_gas`, `payment.received/success` | API **[docs]** |
| Policies | `ALLOW` / `DENY` rules on `withdrawal.*`, `wallet.*`, `workspace.*`, `principal.*`; six shipped templates | API, approval-gated **[docs]** |
| Approval Groups | named N-of-M member set, assignable to wallets and policies | **dashboard only** **[live]** |
| Auto-Approval Limit | per wallet, USD, withdrawals below it skip approval | **dashboard only** **[live]** |
| Roles | Owner, Admin, Signer, Proposer, Viewer, Guest — per workspace | dashboard **[docs]** |
| Address Book | multi-chain counterparty records; `is_whitelisted` and `address_age_sec` in policies | **dashboard only** **[docs]** |
| Sweep tasks | auto-consolidate at a USD threshold to an internal wallet or an address-book entry | API + dashboard **[docs]** |
| Checkout | hosted payment page, USD-priced, `destination_wallet_id`, underpayment tolerance | API **[docs]** |
| API keys | wallet-scoped, permission-scoped (`view_transaction`, `stake`, …) | **dashboard only** **[docs]** |
| KYT | `kyt_status` per transaction: `cleared`, `flagged`, `approved`, `rejected` | API read **[docs]** |
| Audit log, policy history, alerts | who proposed, who approved, what changed; Telegram alerts | dashboard **[docs]** |

---

## 3. Four constraints that decide the design

**C1 — Approvals cannot happen through the API.** Approving needs a dashboard session and a fresh
2FA code, deliberately, "so an integration cannot approve its own orders" **[live]**. There is no
iframe (both hosts send `x-frame-options: DENY`) and no credential relay **[live]**.
→ Any approval a *customer* performs must live in our app. Fystack's approval queue is for our ops
team and for actions we refuse to let the API take alone.

**C2 — Roles are workspace-scoped, not wallet-scoped.** A "Signer" is a signer for the whole
workspace **[docs]**. There is no per-child role, no per-account permission.
→ Parent/child roles, per-child permissions and per-member limits must be our data model.

**C3 — Several admin surfaces are dashboard-only.** Approval Groups, Auto-Approval Limit, Address
Book, users, API keys, and workspace creation have no API **[docs]/[live]**.
→ Budget an ops runbook, not a provisioning API. One portal step per workspace for the approval
group, one per child if you want per-child keys.

**C4 — Stellar is the awkward chain.** Gas sponsorship covers "EVM, Solana, and TRON" and not
Stellar **[docs]**; Fystack does not fund Stellar accounts **[live]**; a new Stellar account costs
1 XLM of base reserve plus 0.5 XLM per trustline, and the withdrawal API takes only
`asset_id`, `amount`, `recipient_address` — **no memo, no category, no note** **[docs]**.
→ We fund accounts ourselves, we cannot pass a Stellar memo, and every report tag is ours.

---

## 4. Idea 1: shared account with roles and approval limits

### 4.1 The objects to build

```
account            household | merchant team | NGO | agent operator
  members[]        role: owner | approver | spender | viewer
  limits           per-transaction, per-day, per-month, per-asset, per-category
  approval_policy  threshold, approver set, escalation, quiet hours
  wallets[]        child accounts, each one Fystack wallet + one on-chain address
  ledger[]         our own double-entry record; Fystack is not the book of record
```

One Fystack wallet per **child account**, never one per member. Members are our rows; the wallet is
the money. This matters because Fystack's own limit machinery (Auto-Approval Limit, policies) keys
off the wallet, so a wallet per child is exactly the right granularity for a cap per child.

### 4.2 Two layers of approval, with a hard ceiling between them

| Layer | Owner | Enforces | Fails how |
| - | - | - | - |
| Product approvals | our app | roles, allowances, quorum, 2FA, device binding, business rules | a bug moves money *up to the ceiling* |
| Custody guardrails | Fystack policies | hard per-wallet caps, velocity, deny-lists, workspace backstop | a bad rule blocks a legitimate payout |

The rule that makes this safe: **our app may auto-approve only below a Fystack `DENY` cap.** Set the
`DENY` ceiling at or just above our own auto-approval limit, so the worst case for a compromised API
key is the same as the worst case for a compromised app — bounded, and visible.

Concretely, for a child wallet with a $200/day allowance:

```json
{ "effect": "DENY",  "condition": "wallet.projected_outflow_24h > 250" }
{ "effect": "DENY",  "condition": "withdrawal.value_usd > 200" }
{ "effect": "DENY",  "condition": "wallet.withdrawal_count_1h > 10" }
{ "effect": "ALLOW", "condition": "withdrawal.value_usd <= 200" }
```

`projected_outflow_24h` counts pending withdrawals, which is what makes it a real cap rather than a
race **[docs]**. `DENY` always beats `ALLOW` **[docs]**, so the ceiling holds even when the allow
rule matches.

Deliberately absent: any `is_whitelisted` condition. Address book entries are created in the
dashboard and there is no API for them **[docs]**, so a whitelist rule only fits wallets whose
counterparties are stable and few — merchant settlement, ops payouts. A consumer child pays anyone,
so its protection has to be the amount and the velocity, not the destination.

### 4.3 The limit vocabulary Fystack actually accepts

Read live from `GET /policy/schema` (200) on 2026-12-16. Triggers: `withdrawal.create`,
`web3.transfer`, `web3.contract_call`, `web3.sign_message`, `bridge.create`, `staking.create`.

| Group | Fields |
| - | - |
| `principal` | `user_id`, `role` [owner, admin, signer, proposer, viewer], `initiator_type` [user, api_key], `api_key_id` |
| `withdrawal` | `amount`, `value_usd`, `asset_symbol`, `asset_is_native`, `asset_is_known`, `token_address`, `destination_address`, `network_code`, `is_whitelisted`, `address_age_sec`, `address_book_id`, `destination_is_internal`, `destination_wallet_id` |
| `wallet` | `id`, `purpose` [general, custody, payment, user, one_time_use, gas_tank, deployment], `type` [standard, mpc, hd_mpc], `outflow_1h/6h/24h`, `withdrawal_count_1h`, `pending_outflow`, `projected_outflow_24h`, `asset_projected_outflow_24h` |
| `workspace` | `outflow_1h/6h/24h`, `withdrawal_count_1h`, `network_outflow_1h/6h/24h`, `network_withdrawal_count_1h`, `pending_outflow`, `projected_outflow_24h`, `network_pending_outflow`, `network_projected_outflow_24h`, `initiator_projected_outflow_24h` |
| `context` | `hour`, `day_of_week` |

Four things this settles:

- **Per-member limits are possible.** `principal.user_id` exists, so a cap can follow a person, not
  just a wallet or a key. But a Fystack user is a workspace member invited by email and activated by
  accepting it **[docs]** — right for a business team, wrong for a household. Consumer roles stay in
  our database; business roles can map to Fystack users and get custody-level per-person caps.
- **`withdrawal.destination_wallet_id` pins a transfer to a named internal wallet**, which is exactly
  what a top-up to one specific child should be.
- **`context.hour` and `context.day_of_week` give quiet hours and weekend freezes** without any
  scheduling code.
- **`asset_is_known` and `token_address` let us deny tokens we have not approved**, which closes the
  "someone sends a fake USDC" path at the policy layer.

### 4.4 Why the parent approves in our app, not in Fystack

The parent is a customer. Sending them to a Fystack dashboard to clear 2FA for a $20 top-up is not a
product. So the parent's approval is an event in our database, and the API call that follows is
already authorised — which is only defensible because of §4.2: our app can move at most the ceiling,
and the ceiling is a policy the parent's plan set, not a number the app can change. Policy changes
are themselves approval-gated **[live]**, so the ceiling cannot be raised by the same credential that
spends.

### 4.5 Parent-child specifics worth deciding early

- **Funding is an internal withdrawal.** The API has no internal-transfer call; it takes a
  `recipient_address`, and Fystack recognises the address as internal (`withdrawal.destination_is_internal`)
  for policy purposes **[docs]**. So a top-up is a normal withdrawal to the child's deposit address,
  and the policy can allow internal destinations while denying external ones.
- **Allowance vs account.** An allowance (periodic credit, unused balance expires) and an account
  (child holds a balance, parent sets a cap) are different products. Fystack supports both; the
  ledger and the UX differ. Allowances are easier to explain to a household; accounts are what a
  merchant team needs.
- **The child should not get an API key by default.** A wallet-scoped key would let the child bypass
  our app entirely, including its approvals. Keep the child on our app; reserve wallet-scoped keys
  for agents (§5.4).
- **Our audit is the record.** Fystack will show a withdrawal created by our API key, not by the
  parent, and the withdrawal API carries no note field **[docs]**. So the "who approved what, when"
  story lives in our tables; Fystack corroborates the money movement, not the decision.

### 4.6 What this buys over building it alone

Fystack gives three things that are genuinely hard to replicate: MPC custody where the vendor cannot
sign alone (`hd_mpc`), a policy engine that evaluates *before* signing and counts pending outflow,
and a per-wallet USD ceiling that survives a full compromise of our backend. That is the argument for
Fystack over "just generate keypairs" for the sub-account tier.

---

## 5. What else to build

Ordered by how much of the product they unlock per unit of work.

### 5.1 Batch payouts — the remittance run

A remittance product is a *run*: 400 recipients, one funding event, partial failures. Fystack has no
batch endpoint — one withdrawal per leg, each with its own `X-Idempotency-Key` **[docs]**.

Build: a `payout_run` object with per-leg state, a queue that respects the workspace's
`projected_outflow_24h` cap, and a state machine driven by `withdrawal.*` webhooks. Reuse one key per
leg across retries; never regenerate it, or a retry becomes a second payment **[docs]**.

This is the highest-value piece of engineering on the list, because it is where money actually leaks:
partial failures, duplicate legs, and legs that sit in `PENDING_APPROVAL` because a policy was
stricter than the run expected.

### 5.2 Collections — invoice addresses and deposit webhooks

Two shapes, and they are not interchangeable:

- **Per-invoice deposit address.** Create or reuse a wallet per merchant/invoice, show its address,
  confirm on `deposit.confirmed`, reconcile with `GET /workspaces/:id/transactions?direction=in`
  **[docs]**. Works on Stellar, which is where our merchants are.
- **Checkout.** Hosted payment page, USD only, `destination_wallet_id`, `underpaid_cover_percent`,
  `payment.received` / `payment.success` webhooks **[docs]**. Fine for a card-like flow on EVM
  chains; weaker fit for a Stellar-first product, and its fee schedule is not documented (see §10).

Deposit webhooks may be delivered more than once — deduplicate on `payload.idempotency_key`, not on
`resource_id` **[docs]**.

### 5.3 Treasury sweeps and the float problem

Sweep tasks move funds out of child wallets at a USD threshold, to an internal wallet or an
address-book entry, and one task can be shared by many wallets **[docs]**. That is merchant
settlement for free.

The float problem is Stellar-specific and easy to miss: **every new child wallet needs ~1 XLM before
it exists on chain**, plus 0.5 XLM per trustline, and Fystack will not fund it **[live]**. At
0.4873 USDC/XLM that is about **$0.49 per child wallet** before it can hold a cent of USDC. Build a
funder service that tops up on provisioning, tracks the reserve as an asset, and reclaims it on
account closure (merge account). Without this, onboarding fails silently for exactly the users who
have not deposited yet.

### 5.4 Agent budgets — the differentiator

This is the one place where Fystack's model is better than anything we would build ourselves. A
policy can key on `principal.api_key_id` and cap `withdrawal.value_usd` and
`workspace.initiator_projected_outflow_24h` **[docs]**, and API keys are wallet-scoped **[docs]**.
So:

```
agent wallet  +  wallet-scoped API key  +  policy:
  DENY  principal.api_key_id == "<agent_key>" && withdrawal.value_usd > 25
  DENY  principal.api_key_id == "<agent_key>" && workspace.initiator_projected_outflow_24h > 500
  DENY  principal.api_key_id == "<agent_key>" && !(withdrawal.asset_symbol in ["USDC"])
```

The budget is enforced by the custody layer, not by our app, so an agent that goes rogue — or a
prompt that convinces it to try — hits a wall that does not depend on our code being correct. That is
a real product claim for an agent-native wallet, and it is cheap to implement.

Note the asymmetry: an API key has **no workspace role** **[live]**, so a rule keyed on
`principal.role` silently never fires for it. Always pair with `initiator_type == "api_key"`.

### 5.5 Ledger, reconciliation, statements

Fystack gives transactions and webhooks, not a ledger **[docs]**. Build double-entry: every deposit,
withdrawal, sweep, top-up and fee as a pair of postings, keyed by the Fystack transaction id, with
the webhook as the trigger and `GET /workspaces/:id/transactions` as the daily reconcile.

Verified live: `GET /workspaces/:id/transactions?limit=2` returns `200` with rows carrying `id`,
`wallet_id`, `user_id`, `from_address`, `to_address`, `amount`, `tx_hash`, `direction`, `status`,
`type`, `method`, `tx_fee`, `price_token`, `request_origin`, `description` and the joined `asset`,
`wallet`, `network` objects. That is enough for reconciliation and for attribution ("which of our keys
or users caused this").

Two details that bite: the list is sorted by `updated_at`, so rows move between pages while you read
them — overlap each run by a day and dedupe by `id` **[docs]**; and there is no `wallet_id` filter, so
filter in code **[docs]**. `kyt_status` appears on a transaction only when KYT applies, so treat a
missing field as "not screened", not "cleared".

### 5.6 Ops console and alerts

Approvals that our ops team performs are the popup handoff already described in `Backend.md` §4.5:
show the pending withdrawal with amount and approver count, open the dashboard in a popup, poll the
status. Add Telegram alerts for withdrawal approval and execution **[docs]** — they are the cheapest
real-time audit trail we get.

### 5.7 Compliance surface

Fystack screens addresses and reports `kyt_status` **[docs]**; the withdrawal UI verifies an address
risk score **[docs]**. What it does not do is our record-keeping: purpose of payment, beneficiary
identity, corridor, and the retention policy for each. That is ours, and for remittance it is the
part a regulator asks about first.

### 5.8 Multi-tenant isolation

Workspaces are isolated environments with their own wallets, users, API keys and history, and one
Fystack account can hold several **[docs]**. That is the clean answer for "one workspace per merchant"
— except workspace creation is a dashboard action, and API keys are dashboard-created **[docs]**, so
each new tenant costs a manual step. Until that changes, model tenancy in our database and share one
workspace, using `wallet_purpose` and naming to keep it navigable.

---

## 6. Custody tiering

| Tier | Type | Why |
| - | - | - |
| Consumer child wallets | `standard`, `purpose: user` | instant, cheap, high volume; the cap does the protecting |
| Merchant operating wallets | `mpc` | policy-driven, no per-wallet cosigner ops |
| Treasury | `hd_mpc` with a server cosigner | Fystack cannot sign alone; this is the claim worth making to a merchant |
| Agent wallets | `standard` + strict key policy | budget enforced by policy; revisit if balances grow |

`hd_mpc` needs the HD master created in the dashboard and the cosigner online at creation **[docs]**,
so it is a deliberate choice, not a default.

---

## 7. What not to build

- **Not key management.** No keypairs in our database, no sharding, no custom MPC. That is the vendor.
- **Not a screening service.** No address-risk scoring of our own; consume `kyt_status`.
- **Not a second policy engine for custody limits.** Our limits are product limits; Fystack's are the
  ceiling. Two engines is correct; two *sources of truth for the same number* is not.
- **Not our own 2FA for custody actions.** Ops approvals stay in the dashboard, where the 2FA lives.
- **Not a balance cache treated as truth.** Read balances when they matter; the ledger is for
  reporting, not for deciding whether a payout fits.

---

## 8. Sequencing

**Release 1 — accounts that can hold and move money.** Account/member/role model, child wallets with
Stellar reserve funding, per-wallet policy ceilings, single payouts with idempotency, deposit
webhooks, ledger, statements. This is idea 1, shipped.

**Release 2 — runs and collections.** Batch payout runs with partial-failure handling, invoice
deposit addresses, sweep tasks for merchant settlement, reconciliation job, alerts.

**Release 3 — agents and tenancy.** Agent wallets with wallet-scoped keys and budget policies, ops
console approvals, per-tenant isolation, compliance exports.

---

## 9. Numbers that shape the product

| Number | Value | Source |
| - | - | - |
| New Stellar child wallet, before it can hold USDC | 1 XLM reserve + 0.5 XLM per trustline ≈ **$0.49** at 0.4873 | **[live]**, [docs] |
| Idempotency window | 24 hours, cached response | **[docs]** |
| Auto-Approval Limit | USD, per wallet, 0 means every withdrawal needs approval | **[live]** |
| Default Approval Group | threshold 1, exists in every workspace | **[docs]** |
| Checkout currency | USD only | **[docs]** |
| Withdrawal API fields | `asset_id`, `amount`, `recipient_address` — no memo, category or note | **[docs]** |
| Dust guard | withdrawals under $0.001 rejected, `400 code 2408` | **[live]** |

---

## 10. Open questions, and what settles them

| Question | Why it matters | How to settle |
| - | - | - |
| Does Checkout charge a fee, and to whom? | decides whether it can be a merchant rail | ask Fystack; not in the docs |
| Can a Stellar withdrawal carry a memo? | exchanges need one for deposit attribution | the API has no field; test a withdrawal to an exchange-style address |
| ~~Can a policy reference a workspace member?~~ | answered: `principal.user_id` exists | `GET /policy/schema`, 200 |
| Does a policy key need extra permission to read transactions? | reconciliation depends on it | `GET /workspaces/:id/transactions` returned 200 with the existing key |
| Is a `standard` wallet's key derivable by us? | affects "self-custody" claims for child wallets | Fystack recovery docs; HD seed ownership |
| Per-wallet Guest access semantics | could give a child scoped portal access | dashboard, one experiment |
| Workspace creation by API | decides whether tenancy can be automated | ask Fystack; no endpoint documented |

---

## 11. The short version

Build the account layer ourselves — roles, allowances, approvals, ledger — because Fystack has no
account object and cannot approve on a customer's behalf. Lean on Fystack for what it is genuinely
good at: MPC custody, per-wallet USD ceilings that survive a backend compromise, per-API-key agent
budgets, sweep tasks, and KYT status. Then spend the engineering on the three things the vendor does
not sell: **payout runs, the Stellar float, and reconciliation**.
