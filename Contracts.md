# Contracts: batch pay, and a pool that hides who paid whom

Two Soroban contracts and one zk circuit. Both contracts are live on testnet, deployed from this
repository on 2026-12-19, and both are exercised by the smoke script against real USDC.

| Piece | Where | Live (testnet) |
| - | - | - |
| Batch payment | `contracts/batch-pay/` | `CBPNCFRPO6G2FSPKN6H4JKYNWDOG4SY5CCYJ7PZ362JW4Q6UIWK6SD76` |
| Shielded pool (private payment, private gift, settlement) | `contracts/shield-pool/` | `CCVCEZRQZUZVJFTJTOVFJJZ7654C3XOFHRX35YNWU57IDNJN7SL7VHSV` |
| Groth16 circuit | `circuits/` | proving key 5.3 MB, 11,849 constraints |
| USDC (Circle, testnet) | Stellar Asset Contract | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |

`npm run contracts:smoke` reproduces this, end to end, on testnet:

```
batch-pay   CBPNCFRPO6G2FSPKN6H4JKYNWDOG4SY5CCYJ7PZ362JW4Q6UIWK6SD76
  fee_bps 30  cap 200
  paid 3 recipients 7500000 stroops, fee 22500
shield-pool CCVCEZRQZUZVJFTJTOVFJJZ7654C3XOFHRX35YNWU57IDNJN7SL7VHSV
  denominations 1000000 / 10000000 / 100000000 stroops
  deposited 2 notes of 1000000 stroops in one transaction
  tree holds 2 leaves, the new notes are at 0 and 1
  settled 2 notes in one transaction (76108281 cpu instructions, 253337 stroops of resource fee)
  nullifier spent: true
  nullifier spent: true
```

The proofs in that run were generated on the calling machine, from notes deposited one transaction
earlier, and verified by the contract against a Merkle root it had computed itself.

---

## 1. Batch payment

A merchant paying forty suppliers today signs forty payments, or hands a custodian the keys. This
contract does it in one transaction: one signature, one fee, all or nothing.

```rust
pay(from: Address, asset: Address, payments: Vec<Payment>) -> i128   // returns the fee charged
```

`Payment { to: Address, amount: i128 }`. The contract charges `total * fee_bps / 10_000`, rounded
down, and sends it to the treasury in the same transaction; every recipient is paid in full. A
transfer that fails reverts the batch — there is no half-paid state.

| Guard | Why |
| - | - |
| `fee_bps` at construction, `max_fee_bps` as a hard ceiling | An admin can move the rate but cannot set it above the ceiling, and the ceiling itself is capped at 1,000 bps (10%) |
| 100 payments per call | Bounds the footprint; more than that is several calls |
| `amount > 0` per payment, non-empty batch | A zero payment is a typo, not a transfer |
| Fee rounds down | 1.8 stroops of fee is 1, never 2 — the rounding never favours the house |

Eleven tests cover the arithmetic at the edges (a 1-stroop payment pays no fee), the ceiling
behaviour, the revert on a failed transfer, and the constructor's refusals.

---

## 2. The shielded pool

### 2.1 The obvious design leaks everything

The tempting way to hide a payment on a transparent chain is to hash a secret into the deposit and
reveal it on withdrawal. It does not work: the hash is in the deposit's calldata and in the
withdrawal's calldata, so anyone can join the two rows of the ledger and recover sender, recipient,
amount and timing. Hashing the calldata only hides what was already public.

What is needed is a proof that *"I know a deposit in this pool"* that reveals neither which deposit
nor who made it. That is a zk-SNARK, and Stellar has had the primitives since Protocol 25: BN254
pairings and a Poseidon permutation, both as host functions.

### 2.2 The note

A note is a pair of field elements, `(secret, salt)`, held by whoever the payer chooses to give them
to. Nothing about the note exists on chain until it is spent.

```
commitment = Poseidon(secret, salt)
leaf       = Poseidon(commitment, amount)      ← the contract computes this at deposit
nullifier  = Poseidon(secret)                  ← published once, at spend
```

The contract, not the client, hashes the leaf. A note therefore cannot claim to be worth more than
was paid in: the amount is bound to the commitment by the same hash the circuit proves membership of.

### 2.3 Denominations

A note of every possible value is its own fingerprint. Two deposits of 249.63 USDC, twenty minutes
apart, are a correlation no proof can undo — the withdrawal is unlinkable, but the *amount* still
points at who deposited it.

So the pool only mints notes in a small set of amounts, fixed at construction and only ever added to:

```rust
__constructor(admin, vk, denominations: Vec<i128>)   // 0.1, 1 and 10 USDC by default
add_denomination(amount)                             // admin only, append-only
denominations() -> Vec<i128>
```

The anonymity set becomes every unspent note of that size, which is the only anonymity set that
matters. A 250 USDC deposit becomes two 100s and five 10s, and the two 100s that leave later can
belong to anyone.

The check lives in the contract rather than the circuit, and that is sound: `amount` is already a
public input bound to the leaf by the proof, so the contract is narrowing the domain of a value the
proof has already pinned down. No circuit change, and no way to spend a note at an amount the pool
would not accept. It is also checked *before* the pairing check, so a wrong amount costs nothing.

There is deliberately no way to remove a denomination. Removing one freezes every unspent note of
that size forever, and the set is capped at 16 because the membership check is a scan.

### 2.4 Composing an amount

`deposit_many` mints several notes in one call — one authorisation, one transfer, one fee:

```rust
deposit_many(from, asset, notes: Vec<Deposit>) -> u32     // Deposit { commitment, amount }
```

Without it, a 250 USDC deposit against denominations of 1, 10 and 100 would be seven transactions,
and nobody would use the pool.

### 2.5 Deposit, tree, withdrawal

Each asset gets its own append-only Poseidon Merkle tree of depth 20 — 1,048,576 notes. The
contract keeps the frontier, so an insert costs 20 hashes and no storage of the tree. The last 30
roots are retained, so a proof made in a browser is not invalidated by a deposit that lands while the
user is signing.

```rust
deposit(from, asset, amount, commitment) -> u32          // index of the leaf
withdraw(asset, proof, root, nullifier_hash, amount,
         recipient, relayer, relayer_fee)
withdraw_many(asset, spends: Vec<Spend>) -> u32
```

`withdraw` checks, in this order: the amount is a denomination, the nullifier has not been spent
(cheap, and it is the common failure), the Groth16 proof verifies against the seven public inputs,
the root is one of this asset's last thirty — and only then burns the nullifier and pays. A failed
proof does not burn a nullifier, so a malformed proof costs the caller their fee and nothing else.

### 2.6 Settlement: why one payout should not be one transaction

The pool's token balance is public. A single withdrawal of 250 is therefore visible as a 250 balance
delta, however good the proof is. `withdraw_many` spends several notes and pays every recipient in
one transaction, so what an observer sees is one balance movement for a batch of payouts:

```
one withdrawal of 250      → balance −250
a batch of two 100s        → balance −200, two recipients paid
```

Each `Spend` carries its own proof, root, nullifier, recipient, relayer and fee, so a settlement
operator can collect a fee per payout and each proof stays bound to exactly the payout it authorises.
All or nothing: one bad proof reverts the batch, so a settlement never half-happens.

The trade-off is co-spend linkage: the notes in one batch are visibly spent together, which tells an
observer that those notes share an operator (not a depositor). For a merchant settling its own
payouts that is already public knowledge.

The cap is four spends per call, and the network binds first: two proofs measured 76.1M of the 100M
instruction budget, so **two is what fits today**, at about 253,000 stroops of resource fee for the
pair. The contract cap sits above the network's limit on purpose — the budget is a network parameter,
and raising it should not need a redeploy.

### 2.7 The circuit

`circuits/withdraw.circom`, 11,849 constraints, BN254, Groth16:

| Public input | Bound to |
| - | - |
| `root` | the Merkle root the path folds to |
| `nullifierHash` | `Poseidon(secret)` |
| `amount` | the leaf, `Poseidon(commitment, amount)` |
| `recipient` | nothing in the circuit — the contract requires it as a public input, which binds it to the proof |
| `relayer` | as above |
| `relayerFee` | as above |
| `newCommitment` | as above; non-zero turns the spend into a gift |

Private: `secret`, `salt`, `commitment`, and the 20-element path.

Every public input is either checked by the circuit or fixed by the proof, so a pending withdrawal
cannot be redirected: change the recipient and the pairing check fails. That is what makes relayers
safe — a relayer can pay the Soroban fee on a recipient's behalf, take `relayerFee` for it, and
cannot touch the rest.

### 2.8 What is private, and what is not

| | Visible on chain | Hidden |
| - | - | - |
| Who paid whom | — | the link between deposit and withdrawal |
| Amount | yes at deposit; at withdrawal only which denomination left, and the batch total | the split inside a batch |
| Asset | yes | — |
| Timing | yes | — |
| Note ownership | — | who holds a note between deposit and spend |
| Relayer | yes, when one is used | — |

The honest summary: the pool hides the *link*, denominations keep the amount from being a
fingerprint, and batching hides the split. It does not hide that money moved, when, or in what asset.
Deposits are public in full, so the deposit side of the link is the user's problem to break — fund
the depositing account from somewhere that is not obviously yours.

### 2.9 The trusted setup

The verifying key was produced by a **development ceremony**: a single contribution with a fixed
entropy string, run by `circuits/build.mjs`. Whoever ran it could forge proofs for that key, which is
exactly why a real deployment needs a multi-party ceremony with published transcripts, and why the
key is passed to the constructor rather than compiled in — a pool is bound to one key, and a
compromised key means a new pool, not a patched one.

The verifier itself follows the Stellar `groth16_verifier` example: fold the public inputs into
`vk_x` with `IC`, then one pairing product
`e(-A, B) · e(α, β) · e(vk_x, γ) · e(C, δ) == 1`. The proving key is 5.3 MB and a proof is 256 bytes,
so the client cost of privacy is one proof generation and about 450 bytes of calldata.

---

## 3. Private gifting

A gift is a note with no owner and a message attached. The message has to be readable — that is the
point of it — so it is public; the sender is not.

```rust
deposit_gift(from, asset, amount, commitment, message) -> u32   // fund a gift from a wallet
gift_note(asset, proof, root, nullifier_hash, amount, new_commitment, message) -> u32
message(commitment, amount) -> Option<Bytes>                    // the claimer reads it
```

Two paths, because they hide different things:

* **`deposit_gift`** — the payer's address is in the transaction (they funded it), the message is in
  the event, and the claimer is not. Good for "here is money, from me, but do not publish my name
  next to yours".
* **`gift_note`** — spends an existing note to mint a new one with a message. The value never leaves
  the pool and no address of the sender appears anywhere in the transaction: the only address in it
  is the one paying the network fee. This is the one that actually hides the giver.

The message is stored against the leaf, so `message(commitment, amount)` answers only for someone who
already holds the note — asking reveals nothing, and a wrong guess returns `None` rather than an
error. Messages are capped at 280 bytes: long enough for a sentence, short enough that the pool
cannot be used as cheap storage.

A test proves the pairing the other way round too: the gift proof, presented as a plain withdrawal
with a recipient and no new commitment, fails. `newCommitment` is a public input, so the two uses of
the same circuit are not interchangeable.

---

## 4. Building and testing

```bash
npm run contracts:build     # wasm, for wasm32v1-none
npm run contracts:test      # 31 tests, both crates
npm run contracts:deploy    # upload wasm, create both contracts, print ids
npm run contracts:smoke     # pay a batch, deposit, prove, settle — on testnet

cd circuits && npm run build   # circuit, dev ceremony, fixture for the Rust tests
cd circuits && npm test        # re-prove and fail if the committed fixture went stale
```

The tests are not mocks. `contracts/shield-pool/src/fixture.rs` is generated by the circuit build and
holds a real verifying key and three real proofs — a payment, a gift and a second payment for a
settlement batch — so `cargo test` runs the actual pairing check against the actual key. If the
circuit changes and the fixture is not regenerated, `npm test` in `circuits/` says so. Proving is
randomised, so that check masks the proof bytes and re-verifies the fresh ones rather than diffing
the file.

One build note: `soroban-sdk` 30 refuses a plain `cargo build` for wasm unless it believes the
Stellar CLI is present, because the CLI is what shakes the contract spec. The `contracts:build`
script sets `STELLAR_CLI_VERSION=30.0.0` and targets `wasm32v1-none`; with `stellar-cli` v30
installed, `stellar contract build` is the canonical path and produces the same artifact.

Environment, for the deploy and smoke scripts:

| Variable | Meaning |
| - | - |
| `AEVUM_BATCH_PAY`, `AEVUM_SHIELD_POOL` | contract ids, printed by `contracts:deploy` |
| `AEVUM_FEE_BPS`, `AEVUM_MAX_FEE_BPS` | batch fee at construction (default 30 bps, cap 200 bps) |
| `AEVUM_DENOMINATIONS` | note sizes at construction, stroops, comma-separated (default `1000000,10000000,100000000`) |
| `AEVUM_ASSET` | asset contract; defaults to Circle testnet USDC, derived from its issuer |
| `SOROBAN_RPC_URL` | defaults to `https://soroban-testnet.stellar.org` |

---

## 5. The yield router is not built

Moving balances between DeFindex, Blend and Spectra, with live rates and risk labels, is designed and
deliberately deferred: it is a different risk (counterparty, not cryptography) and it would have
delayed the two things above. The research it would rest on — which venues are live on testnet, what
their contracts expose, what the rates actually are — is in [Aggregator.md](Aggregator.md).

---

## Appendix: wire formats

Public signals, in order:
`root, nullifierHash, amount, recipient, relayer, relayerFee, newCommitment`.

An address as a field element is `sha256(ScVal XDR of the address)` with the top byte cleared, so the
value is always below the BN254 scalar modulus. `recipient`, `relayer` and `newCommitment` are zero
when unused, and `relayerFee` must be zero when there is no relayer.

BN254 points are serialised the way the host expects, which is Ethereum's uncompressed encoding: G1
is `be(x) ‖ be(y)` (64 bytes); G2 is `be(x.c1) ‖ be(x.c0) ‖ be(y.c1) ‖ be(y.c0)` (128 bytes) — note
that snarkjs orders G2 coordinates as `[c0, c1]`, so the halves are swapped on the way in. `proof` is
`{ a: G1, b: G2, c: G1 }`.

Contract structs are ScMaps with symbol keys in canonical order, so `Spend` is
`amount, nullifier_hash, proof, recipient, relayer, relayer_fee, root` and `Deposit` is
`amount, commitment`.

Notes are `be(32)` field elements throughout; a nullifier is stored under its own 32 bytes, and a
gift message under the leaf it belongs to.
