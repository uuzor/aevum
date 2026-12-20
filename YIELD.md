# Yield router

A balance that moves between lending venues on live rates, with the risk stated next to the number.
`npm run yield:smoke` is the whole argument: it checks the rate math against vectors computed by hand,
then reads every venue and prints what each one actually said.

## What the venues pay, measured

Read on 2026-12-16 from `get_reserve(USDC)` on each pool, through the model below:

| Venue | Supply APY | Utilisation | Supplied | Free to withdraw | Audits on record |
| - | - | - | - | - | - |
| **YieldBlox** · USDC/EURC | **3.0342%** | 65.85% | 50,787 | 17,345 | none |
| Blend · Etherfuse | 0.0452% | 15.04% | 5,475 | 4,652 | 3 (Blend) |
| Blend · Fixed | 0.0008% | 0.18% | 11,522,002 | 11,500,828 | 3 (Blend) |
| Precept · XLM/USDC | 0.0000% | 0.01% | 50,766 | 50,763 | none |
| DeFindex · Blend USDC vault | unavailable | — | — | — | 2 |

**There is exactly one real rate on Stellar USDC, and it is 300 bps wide.** YieldBlox's pool pays
3.03% because it is 66% utilised — it has borrowers. Blend's $11.5M pool pays nothing because it has
$21k of debt. That is the whole of the yield market: `borrowRate × utilisation`, and one pool is
the only one with utilisation.

The spread is the product. A router that moves idle USDC from Blend Fixed (0.0008%) to YieldBlox
(3.0342%) captures 299 bps, and `npm run yield:smoke` now plans exactly that:

```
targets blend-yieldblox 600.00
move 600.00 idle → blend-yieldblox (299 bps, the best that clears the policy)
note 400 stays idle: every eligible venue is at its concentration or liquidity cap
skip blend-fixed: 0 bps is below the 25 bps floor
```

Three things about that venue belong on screen next to the rate, and are: it holds $50k, so a
$100k deposit moves the rate and the exit; the ecosystem index records **no audit** for YieldBlox and
**no stated operating status**; and its admin is the YieldBlox DAO contract, so changes are governed
by a vote rather than by one key. High yield on a thin, unaudited, status-unknown pool is the exact
shape of a venue that deserves a warning label rather than a ranking.

## Where the venue list comes from

The list is no longer assembled from blog posts. `lumenloop/stellar-ecosystem-db` is a generated
export of the Stellar ecosystem: **998 projects**, 749 of them SCF-funded, 43 with a
`contracts/<slug>.yaml` file of Soroban addresses, and audit records for 58 projects (87 reports,
sourced from Soroban Security), plus a stated `status` per project.

It found three things this file had wrong or missing:

- **YieldBlox's pool** (`CCCCIQSD…`), the only venue paying a real rate. It was in the index as
  "Blend Pool"; the admin address resolves to the YieldBlox DAO contract, which is how it got named.
- **Eight Blend pools**, not the two I had probed. Seven hold no USDC; the eighth is the one above.
- **AXIS's DEX** (`CDEXKHTL…AXIS`) and **XOXNO's eight contracts** (controller, position NFT, central
  pool, swap and price aggregators, oracle adapter) — both had been written off as unreachable.
  AXIS answers `config()` (min trade 0.2, 80 XLM listing fee, oracle `CCRVIC2R…`); XOXNO's central
  pool answers `get_reserves` with `InvalidAction` for my argument, so it is initialised and the ABI
  is wrong, not the contract.

It also confirmed what was already suspected: **all six DeFindex vaults** answer
`Error(WasmVm, MissingValue)` on `total_supply`, not just the USDC/Blend one.

How to use it honestly: the repository is regenerated on every export, so it is a **discovery
source, not a runtime dependency**. Addresses and audit facts are copied into `venues.ts` with a
source link; the id is re-probed on chain before it is trusted. The audit list is a list of reports,
not a verdict — `risk.ts` says so in the label itself.

## The venue matrix, opened one by one

Every entry was probed on chain on 2026-12-16. "Quotable" means the engine can produce a supply rate
from it today.

| Protocol | Role | Contract | State | Quotable |
| - | - | - | - | - |
| **Blend** | pooled lending | pools `CAJJZSGM…` (Fixed), `CDMAVJPF…` (Etherfuse) | live, answers `get_reserve` + `get_config` | **yes** |
| **Templar Precept** | isolated lending | `CDOU4OEO…` (XLM/USDC) | live, Blend fork, `bstop_rate: 0` | **yes** |
| **Curve** | StableSwap AMM | `CCCIPCJD…` (USD3: USDC/USDT0/PYUSD) | live — `name`, `fee` (1 bp), `get_virtual_price` 1.000666 | no — LP fees need volume |
| **Zenex** | perpetuals | market `CCFAGINF…`, vault `CBUVUGE7…` | live — vault `total_supply` answers | no — perp LP, not a stablecoin rate |
| **DeFindex** | yield vaults | factory `CDKFHFJI…`, strategies `CDB2WMKQ…` etc. | deployed, never initialised — every read returns `Error(WasmVm, MissingValue)` | no |
| **Soroswap** | swaps + aggregation | factory `CA4HEQTL…`, router `CAG5LRYQ…`, aggregator `CARVQXFP…` (mainnet); `CDP3HMUH…`, `CCJUD55…`, `CAFVGNF7…` (testnet) | ids verified from `api.soroswap.finance/api/{network}/{name}` | n/a — swaps, not yield |
| **Aquarius** | AMM | router `CBQDHNBF…` | from research, not re-probed today | n/a — LP fees need volume |
| **AXIS** | order book | — | docs are JS-rendered and `api.axis.markets` answers only 404s; no id confirmed | no |
| **XOXNO** | lending + aggregator | — | Cloudflare 403 on every path tried; no id confirmed | no |
| **Spectra** | yield tokenisation | — | not on Stellar; it is an EVM protocol | no |
| **Blend testnet** | — | `CCEBVDYM…` | answers `get_config`, has no reserves | no |

**A correction.** An earlier revision of this file, and the commit that introduced it, claimed the
Curve USD3 id failed its strkey checksum. That was wrong — a transcription error on my side. The id
is valid, the pool is live, and it answers. The lesson is the same one this file keeps making: probe
before writing it down, and probe with the exact string, not a remembered one.

### Why the LP venues are not quotable yet

Curve and Aquarius pay **fees on volume**, not interest on debt. The chain exposes the fee rate
(1 bp on USD3) and the cumulative accrual (`get_virtual_price`), but not the volume, so a single read
cannot produce an APR. Two options, both honest:

- Read `get_virtual_price` on a schedule and derive the realised rate from its growth, exactly as
  `bRate` growth gives a realised lending rate. Needs a time series, so it needs somewhere to keep
  one.
- Take volume from the venue's API and compute `volume × fee / TVL`.

Until one of those exists, these venues stay out of the router rather than being quoted at zero.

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
