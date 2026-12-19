# Yield router

A balance that moves between lending venues on live rates, with the risk stated next to the number.
`npm run yield:smoke` is the whole argument: it checks the rate math against vectors computed by hand,
then reads every venue and prints what each one actually said.

## What the venues pay, measured

Read on 2026-12-16 from `get_reserve(USDC)` on each pool, through the model below:

| Venue | Network | Supply APY | Utilisation | Supplied | Free to withdraw |
| - | - | - | - | - | - |
| Blend · Fixed pool | mainnet | **0.0009%** | 0.18% | 11,528,665 | 11,507,491 |
| Blend · Etherfuse pool | mainnet | **0.0452%** | 15.04% | 5,475 | 4,652 |
| Precept · XLM/USDC | mainnet | **0.0000%** | 0.01% | 50,728 | 50,724 |
| DeFindex · Blend USDC vault | mainnet | unavailable | — | — | — |
| Blend · TestnetV2 | testnet | unavailable | — | — | — |

**There is no yield to route on Stellar right now.** The best USDC rate is 4.5 bps on a pool holding
$5,475. Blend's Fixed pool holds $11.5M and has $21k of debt, so it pays a rounding error; Precept has
$50k supplied and $4 borrowed. Lending yield is `borrowRate × utilisation`, and utilisation is
approximately zero everywhere.

That is not a bug in the reading — it is what the chain says, and it is the single most important
fact about this feature. A router built on these numbers would move nothing, correctly.

## What is not there, and why it matters

The venue list is short because the others did not survive being opened:

| Name | Status |
| - | - |
| **DeFindex** | Factory and strategy contracts exist on both networks; every read (`get_assets`, `total_supply`, `fetch_total_managed_funds`) returns `Error(WasmVm, MissingValue)` — deployed, never initialised. |
| **Spectra** | No Stellar deployment found. It is an EVM yield-tokenisation protocol; it is not in the verified venue set and there is no contract to call. |
| **Curve** | The USD3 pool id in circulation (`CCCIPCJDDIGV7HAVUNAWHOLD3LGJ7N6OLS5RMQGXJFT2QBDNHMF2DKNI`) fails strkey validation, so it cannot be addressed at all. Needs a correct id before it can be quoted. |
| **AXIS** | No confirmed contract id. Cannot be tested, so it is not claimed. |
| **Templar / Precept** | Works — the XLM/USDC market answers `get_reserve` and `get_config`. It is a Blend fork with `bstop_rate: 0`. |
| **Blend testnet** | The pool contract answers `get_config` and nothing else: it has no reserves. Testnet has no live lending venue. |

## The model

Blend v2 and its forks do not expose an APY; they expose a curve and two indices. Reproduced in
`web/src/aevum/yield/rate.ts` from `blend-contracts-v2/pool/src/pool/interest.rs`:

```
supplied   = bSupply × bRate / 1e12
borrowed   = dSupply × dRate / 1e12
utilisation = borrowed / supplied                       (capped at 100%)

borrowRate =
  util ≤ target        → (util/target)·rOne + rBase
  target < util ≤ 95%  → ((util−target)/(95%−target))·rTwo + rOne + rBase
  util > 95%           → ((util−95%)/5%)·rThree + irMod·(rTwo+rOne+rBase)
  (the first two are then scaled by irMod)

supplyRate = borrowRate × utilisation × (1 − backstopRate)
```

Two traps, both load-bearing:

1. **`config.util` is a target, not the current utilisation.** Read it as current and an
   almost-empty pool appears to pay 0.7%. Blend's Fixed pool is 0.18% utilised against an 80%
   target.
2. **Suppliers only earn on debt.** `borrowRate × utilisation` is why an $11.5M pool with $21k of
   borrowing pays nothing regardless of how steep its curve is.

The quote is annual and simple; `aprToApy` compounds it (`e^apr − 1`), because the indices compound
on every accrual.

## Risk labels

Each label is a fact plus its consequence, derived from the venue's own numbers — never from a docs
page. `web/src/aevum/yield/risk.ts`:

| Label | Fires when | What it means |
| - | - | - |
| `illiquid` (danger) | utilisation ≥ 90% | the idle balance may not cover a withdrawal until borrowers repay |
| `thin` (warn) | supplied < 1,000 USDC | a small position moves the rate, and there may be no borrowers |
| `no-yield` (warn) | supply rate is zero | moving here changes custody risk without changing the return |
| `rate-fragile` (warn) | rate > 0 on a pool under 1,000 | the rate moves as soon as anyone deposits, and the exit is only as deep as the pool |
| `backstop-cut` (info) | `bstop_rate > 0` | the supplier keeps the rest; the cut is already in the quote |
| `testnet` (warn) | network is testnet | no real liquidity; a rehearsal, not a return |
| `wrapped` (warn) | kind is vault | risk is the underlying venue plus the vault contract and its fee |
| `unavailable` (danger) | the venue did not answer | the venue's own error, verbatim |

There is deliberately no "audited" label. We have not read an audit for any of these contracts, and
claiming one on the strength of a marketing page is how people lose money.

## The router

`planRebalance` is pure: quotes and positions in, moves out. No network, no wallet, no signing.

| Rule | Default | Why |
| - | - | - |
| `maxPerVenuePct` | 60 | one contract's failure should not be the whole balance |
| `minApyBps` | 25 | below a quarter of a percent, the custody change is not worth it |
| `maxUtilBps` | 9000 | a pool at 97% utilisation is a rate you cannot leave |
| `apyEdgeBps` | 50 | moving costs a fee; churn is how routers lose money quietly |
| `minMove` | 1 USDC | rounding and dust are not worth a signature |
| `keepLiquid` | 0 | a treasury that must fund tomorrow's payouts cannot be 100% invested |

Ordering matters and is enforced: deposits are decided first (including whether the rate edge pays
for the move), then withdrawals are emitted before deposits so a move never needs a float, and a
suppressed deposit restores the funds to the venue that would have funded it instead of stranding
them in idle.

Against today's live quotes, the plan for 1,000 USDC is: **no targets, nothing moves** — every venue
is under the 25 bps floor or unavailable. That is the correct answer, and the smoke asserts it.

## What is built, and what is not

Built: the rate model, the venue adapters, the risk labels, the router, and the smoke that proves all
four against live chains.

Not built, deliberately:

- **Execution.** `supply`/`withdraw` against a Blend-family pool is a `submit` with a `Request` vec;
  it is a real XDR build and it should be written against a venue that answers, not against an empty
  testnet pool. Nothing to move today, so nothing to sign.
- **A savings screen.** Showing 0.0009% across three venues is honest and useless. The screen is
  worth building when a venue pays enough to make the decision interesting.
- **A keeper.** Automatic rebalancing needs a key with a mandate over the balance. That is a custody
  decision, not a feature.

## The decision this raises

A yield router is a distribution product: it needs venues that pay. On Stellar today the paying
venues are not lending pools — they are **LP fee pools** (Aquarius, and Curve once its id is
corrected) and **emissions** (BLND), both of which carry impermanent-loss and token risk rather than
credit risk.

So the choice is:

1. **Wait.** Keep the engine, run `npm run yield:smoke` as a watch, and ship the screen when a
   lending venue clears 25 bps. Cost: nothing. Risk: the moment may not come.
2. **Add LP venues to the same engine.** Aquarius pools pay fees from swap volume, which is real
   revenue today, and the router's policy layer already has the shape for it (`kind: 'lp'`). Cost: a
   different risk model — impermanent loss, not utilisation.
3. **Drop it.** If merchant float is the target, the honest product is instant payout and FX, not
   yield on a 0.0009% base.

`npm run yield:smoke` is the evidence for whichever way that goes, and it will keep being the
evidence as the rates change.
