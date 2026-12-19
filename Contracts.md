# The batch-pay contract

One Soroban contract, live on testnet, for paying many recipients in one transaction with a fee taken
from the same total.

| | |
| - | - |
| Source | `contracts/batch-pay/` |
| Live (testnet) | `CBPNCFRPO6G2FSPKN6H4JKYNWDOG4SY5CCYJ7PZ362JW4Q6UIWK6SD76` |
| Rate | 30 bps at construction, hard ceiling 200 bps |
| Tests | 11 |

```rust
pay(from: Address, asset: Address, payments: Vec<Payment>) -> i128   // returns the fee charged
```

`Payment { to: Address, amount: i128 }`. The contract charges `total * fee_bps / 10_000` rounded down,
sends it to the treasury in the same transaction, and pays every recipient in full. A transfer that
fails reverts the batch: there is no half-paid state.

| Guard | Why |
| - | - |
| `fee_bps` fixed at construction, `max_fee_bps` as a hard ceiling | An admin can move the rate but not past the ceiling, and the ceiling itself is capped at 1,000 bps |
| 100 payments per call | Bounds the footprint; more than that is several calls |
| `amount > 0` per payment, non-empty batch | A zero payment is a typo, not a transfer |
| Fee rounds down | 1.8 stroops of fee is 1, never 2 — rounding never favours the house |

## When to use it, and when not to

A classic Stellar transaction already carries N `payment` operations: one signature, one fee, atomic,
no contract. For a person sending to a few addresses, that is strictly better — it costs the base fee
instead of a Soroban resource fee plus 30 bps, and it appears in the activity feed, because it *is* a
payment.

| | Classic multi-op | This contract |
| - | - | - |
| Who it is for | a user paying a few addresses | a merchant or the API settling many |
| Fee | base fee × N | resource fee + 30 bps to us |
| Activity feed | visible, N entries | invisible — Horizon `/payments` does not see a contract call |
| Take rate | none | the point |

So the rule is: user-initiated multi-send goes through `Operation.payment[]` in one transaction;
`batch-pay` is for settlement where the fee is the product and the payer is a business.

## Building, testing, deploying

```bash
npm run contracts:build     # wasm, for wasm32v1-none
npm run contracts:test      # 11 tests
npm run contracts:deploy    # upload the wasm, create the contract, print the id
npm run contracts:smoke     # pay three recipients on testnet
```

`contracts:build` sets `STELLAR_CLI_VERSION=30.0.0` and targets `wasm32v1-none`, because
`soroban-sdk` 30 refuses a plain `cargo build` for wasm otherwise; with `stellar-cli` v30 installed,
`stellar contract build` is the canonical path and produces the same artifact.

| Variable | Meaning |
| - | - |
| `AEVUM_BATCH_PAY` | contract id, printed by `contracts:deploy` |
| `AEVUM_FEE_BPS`, `AEVUM_MAX_FEE_BPS` | rate at construction (default 30, cap 200) |
| `AEVUM_ASSET` | asset contract; defaults to Circle testnet USDC, derived from its issuer |
| `SOROBAN_RPC_URL` | defaults to `https://soroban-testnet.stellar.org` |

## A note on the shielded pool

`contracts/shield-pool/` and `circuits/` were built, tested (31 tests, real Groth16 proofs verified
on chain) and then removed on 2026-12-19: the product needs a payment path users will actually take,
and a pool that hides the deposit-to-withdrawal link but not the amount, the timing or the deposit
itself does not carry a merchant payment flow on its own. The two contracts deployed from it
(`CCVCEZRQ…`, `CCNMVOHW…`) still exist on testnet and are simply unused — Soroban has no
self-destruct.
