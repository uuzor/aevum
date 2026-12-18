# Bridging providers: who lets us charge a fee

`Resource.md` lists four cross-chain entries for Stellar — USDT0 over LayerZero, Circle CCTP,
LayerZero itself, and Axelar — which come down to three distinct protocols, since LayerZero appears
twice. This brief answers one question about them: **does any provider let a third party take a fee out of a transfer, the way Aquarius's
provider-fee collector does for swaps?**

Everything marked **verified** was checked against the live network or a live API on 2026-12-16.
No implementation was written.

How each claim was checked:

| Method | What it proves |
| - | - |
| `simulateTransaction` on `MessageTransmitter.get_local_domain` (testnet and mainnet) | the CCTP contracts exist and this chain is domain 27 |
| `simulateTransaction` on the USDC SAC `name` / `symbol` / `decimals` | which USDC the bridge actually moves |
| `simulateTransaction` on USDC `approve(TokenMessengerMinter, …)` | the allowance path works with our own testnet USDC |
| `simulateTransaction` on `deposit_for_burn` | the argument encoding is right; the call reaches the contract's own checks |
| `simulateTransaction` on the USDT0 OFT `default_fee_bps` / `fee_deposit_address` / `peer` / `quote_oft` / `quote_send` (mainnet) | whether a fee is configured, which routes exist, and what the messaging fee is |
| `simulateTransaction` on Axelar ITS `chain_name` / `gas_service` (testnet) | the ITS contract is live and which chain it belongs to |
| `GET /v2/burn/USDC/fees/27/6?forward=true` on Iris | Circle's actual protocol and forwarding fee |
| Provider docs (Stellar, Circle, LayerZero, Axelar) | the fee interfaces and their access control |

---

## 1. Verdict

| Provider | Live on testnet | Fee we can charge | Mechanism |
| - | - | - | - |
| **Circle CCTP** | **yes**, and it moves *our* USDC | **none from the protocol** | only through a contract we own: a burn wrapper or our own forwarder |
| **LayerZero OFT** (USDT0) | no, USDT0 is mainnet only | **none on USDT0's deployment** | the OFT standard has a native bps fee, but only the OFT owner can set it; from Stellar only Ethereum is a configured peer |
| **Axelar ITS** | **yes** (`stellar-2026-q1-2`) | **none** | gas only, paid in XLM to the Gas Service |
| **LayerZero messaging** (custom OApp) | per their docs, **not probed** | none from the protocol | you build your own contract and your own fee |

The one-line answer: **no bridge on the list gives an integrator a fee on its own deployment.** The
only first-class provider fee in this set is LayerZero's OFT fee, and it belongs to whoever owns the
OFT — on Stellar that is Tether's USDT0, not us. Every other route to bridge revenue is a contract
we write and own, which is the same shape as the Aquarius collector except that nobody hands it to
us.

---

## 2. Three things people mean by "provider fee"

Worth separating, because the answer differs:

1. **A protocol fee the bridge itself charges.** Circle's, LayerZero's DVN/executor fee, Axelar's gas.
   This is revenue for the bridge, not for us. We can only pass it through.
2. **A fee hook the bridge exposes to the token or app owner.** LayerZero's OFT `fee_bps` +
   `fee_deposit_address` is the only one here. It is real, it is on-chain, and it is gated on
   ownership of the OFT contract.
3. **A fee we take in our own contract that sits in the path.** Universal, and the only option for
   CCTP and Axelar. It is not an integration, it is a build: the user's funds must touch our
   contract before or after the bridge, and that contract must be non-custodial and atomic.

Only (2) is what Aquarius gave us. Nothing in the bridge list offers it to a third party.

---

## 3. Circle CCTP — the only bridge that works with our testnet USDC

### 3.1 Verified addresses and domain

| Surface | Testnet | Mainnet |
| - | - | - |
| `TokenMessengerMinter` | `CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP` | `CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL` |
| `MessageTransmitter` | `CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY` | `CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV` |
| `CctpForwarder` | `CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ` | `CBZL2IH7F6BIDAA3WBNXYKIXSATJGMSW7K5P5MJ6STX5RXN47TZJDF5T` |
| USDC SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` |

Verified live:

```
MessageTransmitter.get_local_domain()  testnet -> 27
MessageTransmitter.get_local_domain()  mainnet -> 27
USDC SAC (testnet)  name=USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5  decimals=7
USDC SAC (mainnet)  name=USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN  decimals=7
```

The testnet SAC is the **same issuer our app already uses** (`GBBD47…`), so a testnet CCTP transfer
moves the exact asset sitting in the swap and pay flows. That is not true of USDT0 or Axelar.

The interface is confirmed by simulation, not just by docs:

```
USDC.approve(TokenMessengerMinter, 1.0000000)          -> void
TokenMessengerMinter.deposit_for_burn(1.0 -> domain 6)  -> contract error #9
```

The burn reverting *inside* the contract (rather than failing to decode) is the useful part: the
eight-argument encoding is right and the call reaches the allowance check. A simulation cannot
commit the `approve`, so the burn cannot find the allowance — which is the documented two-signature
problem, not a mistake in the call.

### 3.2 What CCTP actually charges

`deposit_for_burn` has exactly one fee field, `max_fee`, and it covers Circle's fee. There is no
recipient field and no bps for anyone else. Measured from Iris for Stellar (27) → Base (6):

| Network | `minimumFee` (protocol bps) | `forwardFee` (6-dp USDC) |
| - | - | - |
| Testnet (sandbox Iris) | **0** | 52,338 = **$0.052338** |
| Mainnet (Iris) | **0** | 52,915 = **$0.052915** |

So the protocol fee is zero on this route today and the only cost is Circle's flat forwarding charge
if you use their forwarder. Two consequences:

- CCTP is cheap enough to put behind a merchant flow.
- There is nothing to skim: 0 bps of 0 is 0. Our cut has to be ours.

Stellar USDC has 7 decimals and CCTP messages carry 6, so the burn truncates the last decimal. Dust
stays in the sender's account; it does not accrue to anyone.

### 3.3 Where a fee can come from, concretely

**Outbound (Stellar → elsewhere): a burn wrapper.** One contract holds the user's USDC, takes bps,
and calls `approve` + `deposit_for_burn` in the same invocation. This also collapses the flow to one
signature, which Circle documents as the standard reason to write a wrapper. The user sees one
signature, we keep the spread, and the burn still names the user's `mint_recipient`.

**Inbound (elsewhere → Stellar): our own forwarder as `mint_recipient`.** CCTP treats
`mintRecipient` as a contract address, which is why Circle built `CctpForwarder`: it mints to itself
and pays `forwardRecipient` in the same atomic call. A contract we own can do the same and keep bps
on the way through, because the hook bytes are delivered to the recipient contract — Circle's
`forwardRecipient` layout is binding only for Circle's forwarder. We would define our own payload
(recipient + fee terms) and settle atomically, so the funds are never custodied.

That inbound contract is the bridge equivalent of the Aquarius collector: same shape, same
non-custodial guarantee, except the code is ours to write and audit.

### 3.4 Hazards

- **Wrong `mintRecipient` or `destination_caller` strands the funds permanently.** Circle says so
  twice, in bold. A custom forwarder has to be right about both, and it must be tested against the
  real attestation flow, not just simulated.
- **Two signatures by default.** `approve` and `deposit_for_burn` cannot share a transaction (one
  `InvokeHostFunctionOp` per transaction), so without a wrapper the user signs twice.
- **`max_fee` is not refunded when it exceeds the gas used.** Do not pad it.
- **The forwarding service needs a supported route.** Check the destination under "Forwarding
  Service" in Circle's table before promising it in a UI.
- **No Fast Transfer on Stellar.** Burns attest at the finalized threshold (2000) regardless of what
  you request.

---

## 4. LayerZero OFT — a real provider fee, owned by Tether

### 4.1 The standard has what we want

LayerZero's Stellar OFT exposes exactly the mechanism Aquarius has for swaps:

```rust
oft.set_default_fee_bps(&Some(50), &operator);            // 0.5% default, FEE_CONFIG_MANAGER_ROLE
oft.set_fee_bps(&30101, &Some(100), &operator);           // per-destination override
oft.set_fee_deposit_address(&Some(treasury), &operator);  // AUTHORIZER, i.e. the owner
// fee = amount_ld * fee_bps / 10_000, surfaced as Vec<OFTFeeDetail> in quote_oft
```

Resolution order is per-destination, then default, then zero. This is the only first-class
third-party fee in the whole bridge set.

### 4.2 On USDT0 it is switched off, and it is not ours

USDT0 on Stellar is mainnet only. Its OFT is `CBOWOLFSDM5PZXNFIVDMP5NZ7U2GSIHED6H6R446QOHF266XINKUMMF6`
and it is live — `shared_decimals() = 6`, `decimal_conversion_rate() = 10`, matching the Stellar
docs. Its fee state and its peers, read directly:

```
default_fee_bps()      -> none        // no default OFT fee configured
fee_deposit_address()  -> none        // nowhere for a fee to go, even if one were set
peer(30101)            -> 0x6c96de32cea08842dcc4058c14d3aaad7fa41dee   // Ethereum OFT Adapter
peer(30184)            -> none        // Base is not a configured peer from Stellar
peer(99999)            -> none
```

`0x6C96dE32CEa08842dcc4058c14d3aaAD7Fa41dee` is the address USDT0's own deployment table lists as
its Ethereum OFT Adapter, so the Ethereum route is configured and real. Base is not, from this
contract, today.

Quoting 1.0000000 USDT0 out of Stellar:

```
quote_oft  dst_eid=30101  fee_details = []   amount_sent = 10000000   amount_received = 10000000
quote_send dst_eid=30101  native_fee = 79600768 (7.9600768 XLM)   zro_fee = 0
```

So **USDT0 charges no OFT fee today**: no default bps, no deposit address, and an empty
`fee_details`. The only money moving is the LayerZero messaging fee, 7.96 XLM, which at the
testnet-quoted 0.4873 USDC/XLM is about **$3.88 per transfer** to Ethereum. That fee goes to
LayerZero's DVNs and executor, not to any integrator.

One trap for anyone re-running this: `quote_oft` does not validate the destination. A bogus EID
returns the same limits and the same empty `fee_details`, so a quote proves nothing about whether a
route exists. The `peer(...)` getters are the check; the quote only tells you what the fee would be.

To charge the OFT fee we would have to own the OFT, which means issuing our own bridged representation
of a token — a different product from routing other people's assets. Not worth it for fee revenue.

### 4.3 The expensive part is the messaging fee

Worth flagging separately from fees: 7.96 XLM per USDT0 transfer to Ethereum dwarfs a 30 bps cut on
anything smaller than ~$1,300. CCTP's $0.05 forward fee is two orders of magnitude cheaper for
moving dollars. If cross-chain dollars are the product, CCTP is the rail; LayerZero is for messages
and for assets CCTP does not carry.

---

## 5. Axelar ITS — gas only

Verified live on testnet:

```
ITS.chain_name()   -> "stellar-2026-q1-2"
ITS.gas_service()  -> CCLZOCGHHC6F6JCZHEUP53LDQHRBPPCNRYXOVFZFS3O63OGRC47CKCGV
```

The chain name carries the testnet generation: Stellar resets testnet periodically and Axelar
redeploys under a new name (`stellar-2026-q1-2`), so addresses and the chain name must be re-read
after a reset rather than pinned from a blog post.

Fees: `interchain_transfer` takes `gas_token`, an XLM address and amount in stroops, paid to the Gas
Service so the message is relayed. There is no fee field, no fee recipient, and no bps anywhere in
the interface. Axelar's own docs note **Express does not work for ITS**, so there is not even a
fast-path fee to reason about. Token managers on Stellar are the four documented types, with no
`LOCK_UNLOCK_FEE`.

ITS is a fine way to move a token we issue to other chains. It is not a way to earn on transfers.

---

## 6. What this means for Aevum

### 6.1 Recommendation

1. **Do not chase a bridge fee hook. There isn't one to integrate.** The Aquarius collector existed
   because Aquarius built it. No bridge on the list did.
2. **If cross-chain dollars are in scope, use CCTP** and plan on writing two small contracts: a burn
   wrapper for outbound and a forwarder for inbound, each taking bps. That is the only fee-bearing
   design available, and it is ours end to end.
3. **Treat USDT0 as an asset, not a rail.** Accept it, price it, swap it — but do not route revenue
   through its OFT, which is mainnet only and charges us nothing.
4. **Leave Axelar for tokens we issue**, where ITS is the natural fit, and expect no fee.

### 6.2 Economics, before any code

| Flow | Bridge cost | Our 30 bps on $1,000 | Verdict |
| - | - | - | - |
| CCTP Stellar → Base, no forwarder | destination gas only, protocol 0 bps | $3.00 | works |
| CCTP with Circle Forwarding | $0.0529 | $3.00 | works, margin survives |
| USDT0 Stellar → Ethereum (only peer) | 7.96 XLM ≈ $3.88 | $3.00 | margin is negative below ~$1,300 |
| Axelar ITS Stellar → elsewhere | XLM gas quote per transfer | $3.00 | fee only via our contract |

A bps fee dominates a flat bridge cost at merchant ticket sizes; it does not rescue a $3.88
messaging fee on a $50 transfer. That is a product constraint, not an implementation detail.

### 6.3 If we build it, the shape is already proven

The Aquarius work is the template: a contract we own, a bps we configure, an immutable destination,
a claim step, and a smoke test that asserts the balance moved. The CCTP versions differ in one
respect — they must be atomic and non-custodial, because a stuck mint cannot be recovered by anyone,
including Circle.

Minimum credible scope:

- `fee_wrapper.rs`: `approve_and_burn(caller, amount, bps, …)` → approve, keep bps, `deposit_for_burn`.
- `fee_forwarder.rs`: `mint_and_forward(message, attestation, payload)` → `receive_message` to self,
  keep bps, pay the recipient, all in one invocation.
- Both need: destination as an immutable constructor arg, a cap on bps enforced on-chain, and a
  testnet round trip with a real attestation before mainnet.

---

## 7. Unverified, and what would settle it

| Claim | Status | How to settle |
| - | - | - |
| A custom `mintRecipient` can define its own hook payload | **documented**, not tested | deploy a forwarder on testnet and run a real burn → attest → mint |
| Circle's forwarding service covers APAC corridors | **not checked** | Circle's supported-blockchains table, per destination |
| USDT0 OFT fee stays at 0 | true today, **owner can change it** | re-run `default_fee_bps()` and `fee_deposit_address()`; the value is not ours to rely on |
| Axelar ITS mainnet addresses | from docs only | re-read `axelar-chains-config` after the next testnet reset |
| LayerZero endpoint on Stellar testnet | from Resource.md and their docs, **not probed** | `simulateTransaction` on the testnet EndpointV2 |
| `deposit_for_burn` error #9 is the allowance check | inferred from the docs and the approve simulation | commit an `approve` on testnet, then simulate the burn again |

---

## Appendix: the probes, as run

Node, with `@stellar/stellar-sdk` already in the repo. All calls are `simulateTransaction` — read-only,
no fees, no state changes.

```js
// Domain check: proves the contract is live and this chain is CCTP domain 27.
const res = await server.simulateTransaction(tx)   // Contract(id).call('get_local_domain')
res.result.retval                                  // { u32: 27 }

// USDT0 OFT quote. SendParam is a struct, encoded as a map with symbol keys sorted by key.
const sendParam = xdr.ScVal.scvMap([
  new xdr.ScMapEntry({ key: sym('amount_ld'),     val: i128(10_000_000n) }),
  new xdr.ScMapEntry({ key: sym('compose_msg'),   val: b(0) }),
  new xdr.ScMapEntry({ key: sym('dst_eid'),       val: u32(30101) }),
  new xdr.ScMapEntry({ key: sym('extra_options'), val: b(0) }),
  new xdr.ScMapEntry({ key: sym('min_amount_ld'), val: i128(9_900_000n) }),
  new xdr.ScMapEntry({ key: sym('oft_cmd'),       val: b(0) }),
  new xdr.ScMapEntry({ key: sym('to'),            val: b(32) }),
])
// quote_oft -> [limits, fee_details, receipt]; fee_details is [] on USDT0 today.
```

Two things that cost time and are worth remembering: `simulateTransaction` in this SDK version
returns `result.retval` already converted to a native JS value, so `ScVal` accessors throw
`v.switch is not a function`; and a Soroban struct argument must be a map whose keys are sorted,
or the call fails to decode before it reaches the contract.
