# Vault tiers

Three vaults over one adapter, differing only in policy. This file is the spec they are built
against, and every number in it was read from chain on 2026-12-16. `npm run yield:smoke`
re-measures them; when it disagrees with this page, the chain is right.

## The market, as measured

Every USDC venue that answers today. One adapter reaches all of them: they are all Blend v2 or a
fork of it, so `submit` with a `Request` is the whole execution surface.

| Venue | Asset | Supply APY | Utilisation | Supplied | Free to withdraw | Backstop cut |
| - | - | - | - | - | - | - |
| YieldBlox `CCCCIQSD…` | USDC | **3.0340%** | 65.85% | 50,787 | 17,345 | 0% |
| YieldBlox `CCCCIQSD…` | EURC | 1.7860% | 70.11% | 879 | 263 | 0% |
| Blend Fixed `CAJJZSGM…` | EURC | 0.1944% | 45.86% | 68,537 | 37,106 | 20% |
| Blend Etherfuse `CDMAVJPF…` | XLM | 0.1405% | 40.99% | 8,136 | 4,801 | 20% |
| Blend Etherfuse `CDMAVJPF…` | USDC | 0.0452% | 15.04% | 5,475 | 4,652 | 20% |
| Blend Fixed `CAJJZSGM…` | XLM | 0.0034% | 3.37% | 614,412 | 593,728 | 20% |
| Blend Fixed `CAJJZSGM…` | USDC | 0.0008% | 0.18% | 11,522,086 | 11,500,912 | 20% |
| Precept `CDOU4OEO…` | USDC | 0.0000% | 0.01% | 50,766 | 50,763 | 0% |
| YieldBlox `CCCCIQSD…` | XLM | 0.0000% | 0.03% | 514,568 | 514,421 | 0% |
| CAE7QVOM, CBYOBT7Z | XLM | 0.0000% | 0.00% | 231, 2,725 | — | 0–50% |

**The USDC vault can reach four venues.** Everything else in the ecosystem either pays nothing,
answers nothing (all six DeFindex vaults), or is not a lending venue at all (Curve and Aquarius pay
fees on volume; AXIS is an order book; Zenex is perps; Soroswap is swaps).

The EURC and XLM legs are excluded from a USDC vault. Not because they are bad — Blend Fixed's EURC
at 45.86% utilisation is the second-best rate on the chain — but because a vault denominated in
dollars that holds euros or lumens has a price exposure its NAV cannot hedge, and at $263 and $4,801
of free liquidity neither can absorb a deposit worth making.

## Risk tiers

Assigned from facts, not from opinion. Each tier is the conjunction of the row.

| Tier | Audits | Stated status | Free liquidity | Utilisation | Admin |
| - | - | - | - | - | - |
| **R1** | ≥ 3 reports | operating | ≥ $1M | < 50% | — |
| **R2** | ≥ 1 report | operating | ≥ $10k | < 75% | — |
| **R3** | none on record | unknown or unstated | < $10k or > 75% | — | single key or DAO |

| Venue | Audits | Status | Free | Util | Tier |
| - | - | - | - | - | - |
| Blend Fixed USDC | 3 (certora ×2, OtterSec) | operating | $11.5M | 0.18% | **R1** |
| Blend Etherfuse USDC | 3 (Blend's) | operating | $4,652 | 15.04% | **R2** (thin) |
| Precept USDC | none | unstated | $50,763 | 0.01% | **R3** (unaudited, 0% anyway) |
| YieldBlox USDC | none | unstated | $17,345 | 65.85% | **R3** |

## The three vaults

Same wasm, three policies. `maxPerVenuePct` is a share of the vault's own balance;
`venueLiquidityPct` is a share of the venue's free liquidity — the second one is what actually binds.

| | **Reserve** | **Balanced** | **Growth** |
| - | - | - | - |
| Eligible tiers | R1 | R1 + R2 | R1 + R2 + R3 |
| Target weights | 100% Blend Fixed | 80% Blend Fixed, 20% Etherfuse | 30% Blend Fixed, 70% YieldBlox |
| Concentration cap | 100% | 80% per venue | 70% per venue |
| Venue liquidity cap | 25% of free | 25% of free | 50% of free |
| Payout buffer | 20% of NAV | 15% | 10% |
| Min APY to move | 25 bps | 25 bps | 100 bps |
| **Blended APY today** | **0.0008%** | **~0.010%** | **~2.12%** |
| **Max deployable today** | ~$2.9M (25% of $11.5M) | ~$2.9M | **$8,672** (50% of YieldBlox free) |
| Exit | instant | instant | queued if the pool is full |

Read the last two rows together. Reserve can absorb millions and pays nothing. Growth pays 2% and
cannot hold more than **$8,672** before it becomes the reason YieldBlox is illiquid. That is the
whole scaling problem in one line: the vault's size is set by venue depth, not by demand.

## What the tiers are actually selling

| | Promise | Why anyone picks it |
| - | - | - |
| Reserve | your float is somewhere, and you can have it back in one ledger | beats a checking account by nothing, costs nothing, adds no queue |
| Balanced | a little more, still instant | ~1 bp of extra yield; only worth it once Etherfuse has depth |
| Growth | 2%+ on the part of the float you will not touch this month | the only tier with a number worth showing |

None of these is a yield product in the sense a merchant would recognise. Reserve and Balanced
cannot honestly charge a performance fee, because there is no performance. That leaves two revenue
shapes:

1. **Management fee on AUM** — 25–50 bps. At $1M that is $2,500–5,000/yr, and the merchant is paying
   it to earn $8 on the Reserve tier. Only defensible once the blended rate clears the fee, which
   today it does not.
2. **Fee on the Growth tier only** — 10% of yield above a high-water mark. At $8,672 deployed and
   3% APY that is $26/yr. The cap makes the fee irrelevant until venues grow.

Which is the honest conclusion this table forces: **build the vault, price it at zero until it can
pay for itself, and let the fee switch on when a venue has depth.** The contract should support
fees from day one so the switch is a config change, not a redeploy — but shipping with
`mgmt_bps = 0` and `perf_bps = 0` is the only defensible launch, and the merchant can see the
schedule on chain.

## Build order

1. **Vault core** — deposit, withdraw, NAV, share accounting, policy-checked permissionless
   rebalance, fee accrual (configurable, zero at launch). Tested against a mock venue.
2. **Blend adapter** — `supply`/`withdraw`/`position_value` over `Request`, which reaches all four
   venues with one implementation. Tested against Blend Fixed on mainnet with a small position.
3. **Three configs** — Reserve, Balanced, Growth. They are policies, not contracts.
4. **The Growth cap** — read YieldBlox's free liquidity on every rebalance and refuse to take more
   than half of it. Without this the vault is a run on a $50k pool.

## What would change this

- YieldBlox's pool growing past $250k free would let Growth hold real money.
- Any venue reaching 100+ bps with an audit and depth would give Balanced something to do.
- DeFindex initialising would add nine vaults and a second adapter family.
- Aquarius or Curve volume data would open the LP tiers, which carry impermanent loss instead of
  utilisation risk and are a different product.

Until one of those happens, the tiers differ in risk far more than in return, and the honest screen
shows that rather than hiding it behind a blended number.
