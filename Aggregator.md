# Aggregation sources: stocks, yield, swaps

Research brief for turning Aevum Pay into an aggregator. Everything marked **verified** was checked
against the live network or the live API on 2026-12-16; everything else is labelled unverified.
No implementation was written.

How each claim was checked:

| Method | What it proves |
| - | - |
| `getContractInstance` + `getContractMethods` via Soroban RPC (`soroban-rpc.mainnet.stellar.gateway.fm`, `soroban-testnet.stellar.org`) | the contract exists, exposes these entrypoints, and its instance storage (config, tokens, admin) |
| `simulateTransaction` on `name` / `symbol` / `decimals` / `total_supply` | the token is live and issued, and its real on-chain identity |
| Horizon `GET /assets` | classic assets, issuer, holder count, supply, TOML domain |
| Horizon `GET /order_book` and `GET /paths` | SDEX liquidity |
| Live `POST /find-path/` on the Aquarius API | whether a route actually prices today, and the pool it uses |
| `assets()` / `lastprice()` on the Reflector SEP-40 contracts | what the oracle actually prices, at what resolution, and how stale |
| `POST /quote` on the Soroswap API | reachable, but **401 without a key** — no live quote was obtained |

---

## 1. Verdict

| Layer | Usable today | Testnet | Blocker for us |
| - | - | - | - |
| Swap: Aquarius | **yes**, router + free keyless API + route engine | **yes** | none |
| Swap: SDEX (classic path payments) | **yes**, no contract needed | **yes** | classic assets only |
| Swap: Soroswap AMM | **yes** (router/factory verified) | **yes** | none for direct calls |
| Swap: Soroswap Aggregator API | **yes**, best-price across 6 venues | **no** (documented: "no testnet deployment with live venues") | needs `sk_` key, server-side only, 1 req/s free |
| Swap: Curve StableSwap | **yes**, mainnet only | no | stable-to-stable only |
| Swap: SushiSwap V3 | routed by Soroswap; **addresses unverified** | unknown | no public address list found |
| Yield: Blend v2.1 | **yes** | **yes** | none |
| Yield: DeFindex | **yes** (factory + 3 strategies verified) | **yes** | vault creation may need a team key for some strategies |
| Yield: Precept | **yes** (market verified) | no | isolated markets, no protocol fee |
| Quoting / price bounds: Reflector | **yes**, 3 SEP-40 feeds, keyless | **yes** (mirrored prices) | no feed for JQQQ, HYB, the deRWA tokens, USDY, XAUM, USST, MGUSD |
| Stocks / tokenized funds | **yes on mainnet, and only on mainnet** | no | permissioned tokens, thin or missing AMM routes |

The one-line answer: **swaps and yield can be aggregated end to end on testnet; stocks cannot.**
RWA tokens exist only on mainnet, and the only equity token in existence there (JQQQ) has no AMM
route on the venues we can reach without a Soroswap key.

---

## 2. Stocks and tokenized funds

"Stocks" on Stellar means tokenized funds, not single equities. One token gives Nasdaq-100 exposure.

### 2.1 Verified token inventory (mainnet)

| Token | On-chain name | Issuer / org | Contract | Dec | Live supply | Notes |
| - | - | - | - | - | - | - |
| **JQQQ** | `JanusHendersonNASDAQ-100IndexFund` | Centrifuge / Janus Henderson | `CAQYPRTX2E6H6BM57QRBYZWP667FPDYDUHMOQXGXM2HA64KO6AISRFEK` | 18 | **5,000,001.75** | the only equity-index exposure on the network |
| HYB | `NYLIMUSHighYieldBondFund` | Centrifuge / NYLIM | `CBNT35PZXQBXKCNKPA6AL6TXHANGLAZMPE35TJUPI2BCO7OGHVKW3WYA` | 18 | **0** | deployed, nothing issued |
| deJTRSY | `deJTRSY` | Centrifuge | `CBI7UCH5KGSVQRO5H4SUCZUTZABCITZLRHQQZTWL2TK4RZ72TAR6IHRV` | 18 | 7,562,528.80 | short-duration Treasury wrapper |
| deJAAA | `deJAAA` | Centrifuge | `CC64WBDGS6QQP22QTTIACYIXT3WF7BBQEYOQPLTP7GTKYY7PZ74QYGSL` | 18 | 17,909,652.92 | |
| deHYB | `deHYB` | Centrifuge | `CCRTH4IJKVIBU6VQLRHFKDQYWXBEBJJXKDFNWVETLKUJJ7U62HBAZOIH` | 18 | not read | |
| CETES | `CETES:GCRYUGD5…` | Etherfuse | `CAL6ER2TI6CTRAY6BFXWNWA7WTYXUXTQCHUBCIBU5O6KM3HJFG6Z6VXV` | 7 | not read | Mexican sovereign debt |
| USTRY | `USTRY:GCRYUGD5…` | Etherfuse | `CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR` | 7 | not read | US T-bill |
| TESOURO | `TESOURO:GCRYUGD5…` | Etherfuse | `CD6M4R2322BYCY2LNWM74PEBQAQ63SA3DUJLI3L4225U4ZVCLMSCBCIS` | 7 | not read | Brazilian sovereign debt |
| USDY | `USDY:GAJMPX5N…` | Ondo Finance | `CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP` | 7 | not read | yield-bearing dollar |
| XAUM | `Matrixdock Gold` | Matrixdock | `CC2RBGYNCFBCVENIDL5BFBWPH4OUZM2UA3OD2K2N54GLMWCC4KWPVAGO` | 9 | not read | tokenized gold |
| USST | `USST` | STBL Protocol | `CBZ4DCE7PYMUTOAKKUTRSUPT3FJFVOWCSKWUM5A72D6SAVMUJE5JN2PJ` | 7 | not read | see hazard 4.4 |
| MGUSD | `MGUSD` | MoneyGram | `CDK2LDSYUKPEFN3HNE7K7ETUT3VIOBHSOXAK5CTO4A4RKKZQUCAIWCJA` | 7 | not read | no Aquarius pool |

**Decimals are not uniform.** Soroban-native funds (Centrifuge) use 18, SAC-wrapped classic assets
(Etherfuse, Ondo) use 7. Our USDC path assumes 7 everywhere; any aggregator leg must carry decimals
per token or every 18-decimal quote will be off by 10¹¹.

### 2.2 SAFO and SWEEP do not exist

The hackathon brief lists "SAFO, SWEEP and JQQQ". Only JQQQ is real. Horizon returns classic assets
with those tickers, but they are ticker squatters:

- `SAFO`: 2 issuers, best case **3 holders / 7.68 units**, TOML at `hubstrading.org`.
- `SWEEP`: 9 issuers, all with 1–10 holders and TOMLs at `rwa.stellarsynth.org`, `ai.dtcc.network`,
  `lumenhub.org`, `lumenvaultx.org` — airdrop-scam naming patterns.
- `JQQQ` as a classic asset: 2 issuers, 1 holder each. The real JQQQ is the Soroban contract above,
  and it has no classic issuer at all.

Lesson for the aggregator: **verify the contract address, never the ticker.** A curated token list is
the only safe lookup, and even that one is not clean (§6.2).

### 2.3 Where the stocks can actually be bought

| Token | Aquarius route from USDC | SDEX book | Verdict |
| - | - | - | - |
| JQQQ | **`400 does not exist`** | n/a (no classic asset) | no reachable route |
| HYB | no route (0 supply) | n/a | dead |
| deJTRSY / deJAAA / deHYB | **no route** | n/a | liquidity sits on SushiSwap V3 per Soroswap docs — **unverified** |
| CETES | **yes**, pool `CCKGQSQG5JLZBMYMB4HT6M4H7FUC3NK5C75MIHN6627LRAY5B2SYL2AD` | yes, bids 0.0598 / asks 0.0605 vs USDC | tradeable two ways |
| USTRY | **yes**, pool `CCX2TYR4AQTPPMTZOIMP3YIBHAYLLSTXVP47PAGTL753PCQFSKV32MIA` | — | tradeable |
| TESOURO | **yes**, 2 pools, `CAJAQRYP…` → `CAT65JSA4…` | — | tradeable |
| USDY | **yes**, pool `CAFHLHGZXOVNCGFJ7DOXL7JDNMBCEZKDI3LS5NRQH3GXC7CSIMQZHUSM` | — | tradeable |
| XAUM | **yes**, 2 pools | — | tradeable |

Live pricing sample, 10 USDC in (1e8 stroops), Aquarius `find-path`, slippage 1%:

| Out | Quoted | Implied price |
| - | - | - |
| CETES | 1,670,244,315 | 1 CETES ≈ $0.0599 — matches the SDEX book |
| USTRY | 92,175,558 | 1 USTRY ≈ $1.085 |
| USDY | 86,749,103 | 1 USDY ≈ $1.153 |
| XAUM | 2,692,750 | 1 XAUM ≈ $3,713 (gold, 9 dp) |
| USST | 14,437,421,490,321,328,205 | **garbage — see §6.4** |

Reflector corroborates this split exactly: it prices CETES, USTRY and TESOURO, and has no entry at
all for JQQQ, HYB, deJTRSY or deJAAA (§5.2). So the Centrifuge funds are missing from both the routers
and the oracle — a venue gap, not a data gap.

Aquarius depth for these (all-time volume, from `/pools/`): CETES/USDC 2.24M, USDY/USDC 253k, USST/USDC
257k, USTRY/sUSD 199k, TESOURO/sUSD 157k, XAUM/USDC 103k. AMM liquidity is real but thin; any quote
above a few thousand dollars needs the size-check rule in §6.4.

---

## 3. Yield layers

### 3.1 Verified venues

| Protocol | Role | Verified contract(s) | Testnet |
| - | - | - | - |
| **Blend v2.1** | pooled lending, backstop, emissions | PoolFactory `CACUXRNBUFV7BFPKUDLVJFQI6H7EHHNSJPOFJSCWJCYUUYMORM6C63AL`, Backstop `CCS4AZ5ORM6VLLPJTJUFRNXWBMHOO3L5WHHRPL2ZMILE35ZDMQFHOQMJ` | yes |
| Blend pools | the actual supply/borrow venues | `Fixed` `CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD`, `Etherfuse` `CDMAVJPFXPADND3YRL4BSM3AKZWCTFMX27GLLXCML3PD62HEQS5FPVAI` | testnet pool `CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF` |
| Blend Comet | weighted BLND:USDC pool (Balancer style) | `CAS3FL6TLZKDGGSISDBWGGPXT3NRR4DYTZD7YOD3HMYO6LTJUVGRVEAM` | — |
| **DeFindex** | vault factory + strategy contracts; the "one integration, earn yield" layer | Factory `CDKFHFJIET3A73A2YN4KV7NSV32S6YGQMUFH3DNJXLBWL4SKEGVRNFKI` | Factory `CDSCWE4GLNBYYTES2OCYDFQA2LLY4RBIAX6ZI32VSUXD7GO6HRPO4A32` |
| DeFindex strategies | Blend autocompound, RWA wrapper, Kinetic, Gami/Sentora, Precept supply | Blend-USDC `CDB2WMKQQNVZMEBY7Q7GZ5C7E7IAFSNMZ7GGVD6WKTCEWK7XOIAVZSAP`, RWA wrapper `CBYE43TMFQ6ZTGX336I4YOROFU23FKEBHSVY6WM3SAR2HVTLSCURPONU`, Kinetic `CAOK66QTVE2QXWJPDXDX75ULFKUQDN43AXKYWOBZAERCPZOJL2UEBVJW` | USDC blend-v2.1 `CDY2C6TLNPDNETNU5Z6764MJ7WXOX7EB77YGH6HT73XCWA6ANFZJDXIF` |
| **Precept** (Templar) | isolated lending markets, lenders keep 100% of interest | XLM/USDC market `CDOU4OEOBWACSNAH7T72IAR4JXJDNS4ZFVHT7TWILVKVBOR3DZT3VSK2` | no |
| Aquarius LP | AMM fee income + AQUA/ICE rewards, plus limit orders | router `CBQDHNBF…` (§4.3) | yes |
| Curve StableSwap LP | fee income on pegged pairs | USD3 pool `CCCIPCJDDIGV7HAVUNAWHOLD3LGJ7N6OLS5RMGQXJFT2QBDNHMF2DKNI`, factory `CC2DWZ5RDSC5BZKEDQ5BABNUATX5EFJ4GCOENDXULEDVBHH2OKXFKYS5` | no |

Blend pool contracts expose the full 27-method surface (`supply`, `withdraw`, `submit` with
`RequestType` 0–8, `queue_set_reserve`, …), so a direct integration is possible without any backend.

### 3.2 Yield venues referenced but not verified

DeFindex's strategy list names venues we did not open on-chain: **K2 / k2lend** (lending, USDC),
**Upshift** vaults **Gami earnUSDC** and **Sentora USDC**, and **Etherfuse** and **Precept** as
market sources. Their addresses appear only inside DeFindex strategy contracts, so treat them as
"reachable through DeFindex" rather than as independent integrations.

**XOXNO** (hub-and-spoke lending, Position NFTs) and **AXIS / Zenex / Templar Precept UI** returned
Cloudflare 403 or JS-only pages; no contract IDs were confirmed, so none are in the tables above.

### 3.3 What a yield aggregator actually needs

Every venue above is one call shape: `deposit(amount)` → shares, `withdraw(shares)` → amount, and a
`balance`/`get_reserves` read for the quote. DeFindex already wraps its underlying venues behind that
shape with `deposit/harvest/withdraw/balance/asset`, which makes it the cheapest way to offer "earn"
without writing per-venue adapters. The trade-off is a protocol fee and a curated vaults policy.

---

## 4. Swap layers

### 4.1 SDEX — the baseline leg

Classic path payments (`pathPaymentStrictSend` / `pathPaymentStrictReceive`) need no contract, no API
key and no partner agreement, and Horizon `/paths` finds the route. Verified working on CETES/USDC
(order book present). Constraint: classic assets only (`G…` issuer). A pure Soroban token like JQQQ
cannot be paid through SDEX at all.

### 4.2 Soroswap

| Piece | Address / URL | Verified |
| - | - | - |
| AMM Factory | `CA4HEQTL2WPEUYKYKCDOHCDNIV4QHNJ7EL4J4NQ6VADP7SYHVRYZ7AW2` | yes, 12 methods |
| AMM Router | `CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH` | yes, 20 methods (`swap_exact_tokens_for_tokens`, …) |
| Aggregator v3 | `CARVQXFP4JF5ELLXUMQ6DALR346YVGBMQOHB4ENA7SSVXAYABXLBDDC4` | yes, deployed 2026-09-14 |
| Deprecated aggregator | `CAYP3UWLJM7ZPTUKL6R6BFGTRWLZ46LRKOXTERI2K6BIJAWGYY62TXTO` | do not use |
| API | `https://api.soroswap.finance`, `?network=mainnet\|testnet` | reachable; `401 MISSING_CREDENTIAL` without a key |
| Testnet | Factory `CDP3HMUH6SMS3S7NPGNDJLULCOXXEPSHY4JKUKMBNQMATHDHWXRRJTBY`, Router `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD` | **both live** |

The aggregator's own instance storage (read straight off the ledger) confirms what it routes through
and what it charges:

```
admin            GAYID3HFPR7XC7CIOYOEVEHZ6A2MDEYIUEA4BAWAB2OBSSYHQHRIPPER
aqua_router      CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK
soroswap_router  CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH
treasury         CCIGFRCEKN33YOGN37URMPPCWLJ43U2BXNHCLKH7LKUXJJAUTJMFVASK
protocol_bps     10      min_partner_bps  25      paused  false
```

Venues it quotes: `soroswap`, `aqua`, `sushi`, `comet`, `curve` (mainnet only), `sdex` (classic path
payment, opt-in). Flow is quote → build → user signs → send; a Soroban XDR is only valid for **180
seconds**, so build immediately after quoting. Free plan **1 request/s** (burst 5), keys are `sk_…`
and must stay server-side.

### 4.3 Aquarius

| Piece | Mainnet | Testnet |
| - | - | - |
| AMM router | `CBQDHNBFBZYE4MKPWBSJOPIYLW4SFSXAXUTSXJN76GNKYVYPCKWC6QUK` | `CBCFTQSPDBAIZ6R6PJQKSQWKNKWH2QIV3I4J72SHWBIK3ADRRAM5A6GD` |
| Backend API | `https://amm-api.aqua.network/api/external/v2` | `https://amm-api-testnet.aqua.network/api/external/v2` |
| Auth | **none — public, free** | same |
| Router surface | 78 entrypoints (`swap_chained`, `get_pools`, `get_pool`, …) | same |

Endpoints: `POST /find-path/`, `POST /find-path-split/`, `POST /find-path-strict-receive/`,
`GET /pools/`, `GET /statistics/totals/`. The response carries `swap_chain_xdr` ready for the
router's `swap_chained`. Verified live on **both** networks: `XLM → USDC` on testnet returned
`success: true` with an XDR. 388 pools are listed on mainnet; 72 of them hold USDC, and those 72 carry 391M of all-time volume between them (pairs double-count, so read it as scale, not TVL).

This is the only venue with a keyless route engine that works on testnet, which makes it the backbone
for our proof-of-concept.

### 4.4 Curve

StableSwap went live on Stellar mainnet 2026-10 (first non-EVM deployment). Pool `USD3`
(`CCCIPCJD…`, "USDC / USDT0 / PYUSD", 3 coins, 7 dp, fee 0.01%, amplification 100000) verified via
`name`/`symbol`/config. Pool creation is permissionless and the team explicitly invites aggregators to
route through it. **Mainnet only**, stable-to-stable only.

### 4.5 SushiSwap V3

Soroswap's docs state Sushi V3 is a routed venue and that `deJTRSY` liquidity lives there. We could
not find a published Stellar address list (`docs.sushi.com` has no Stellar page; the Soroswap SDK
mentions the venue but not the factory). **Unverified**: treat Sushi as reachable only through the
Soroswap aggregator until an address is confirmed.

---

## 5. Quoting and price bounds: Reflector (SEP-40)

Reflector is the quoting primitive the ecosystem already uses (Blend, DeFindex, OrbitCDP, XOXNO,
EquitX all list it as their feed). Three public clusters per network, all SEP-40:

| Feed | Mainnet | Testnet | Denomination | Coverage |
| - | - | - | - | - |
| Stellar DEX (SDEX-derived) | `CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M` | `CAVLP5DH2GJPZMVO7IJY4CVOD5MWEFTJFVPD2YY2FQXOQHRGHK4D6HLP` | USDC | 52 assets tracked, 21 priced (mainnet) |
| External CEX & DEX | `CAFJZQWSED6YAWZU3GWRTOCNPPCGBN32L7QV43XX5LZLFTK6JLN34DLN` | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` | USD | 16 assets, 12 priced |
| Fiat FX | `CBKGPWGKSKZF52CFHMTRR23TBWTPMRDIYZ4O2P5VS65BMHYH4DXMCJZC` | `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` | USD | 24 pairs, all priced |

Interface, read straight off the contracts: `decimals()` = **14**, `resolution()` = **300 s**, plus
`assets()`, `prices()`, `price(asset, timestamp)`, `lastprice(asset)`, `last_timestamp()`. Encoding:
`Asset::Stellar(<contract>)` is `vec[Symbol("Stellar"), Address]`, `Asset::Other("USD")` is
`vec[Symbol("Other"), Symbol("USD")]`. Observed timestamps were 221–253 s old on both networks, i.e.
the feeds are alive and on schedule.

### 5.1 What Reflector does price (DEX feed, mainnet, live)

`CETES 0.059811` · `USTRY 1.081622` · `TESOURO 0.227649` · `XLM 0.116095` · `EURC 1.067863` ·
`USDGLO 0.999918` · `PYUSD 0.999834` · `yUSDC 0.999636` · `USDT0 0.999145` · `XRF 0.065898` ·
`AQUA 0.00018876`, plus ~10 more. 31 of the 52 tracked assets return no price.

### 5.2 What Reflector does **not** price

**JQQQ, HYB, deJTRSY, deJAAA, USDY, XAUM, USST and MGUSD are absent from `assets()` on all three
feeds.** So the oracle cannot quote the Nasdaq-100 fund, the Centrifuge funds, Ondo's USDY, or the
gold token. The only stock token on the network has no oracle feed at all — which means "route to a
stock" needs issuer NAV data, not a price oracle.

Two bridges do exist:

- **Gold:** the FX feed carries `XAU 3660.10`, enough to bound an XAUM quote.
- **FX:** 24 pairs, including APAC: `PHP 0.015589`, `INR 0.010826`, `CNY 0.149137`, `KRW 0.000743`,
  `HKD 0.127624`, `JPY 0.006191`, `AUD`-class majors via `EUR/GBP/CAD`, plus `KES 0.007671`,
  `NGN 0.000726`. **No SGD, MYR, THB, IDR or VND** — the gaps sit exactly where APAC merchant flow
  is heaviest.

### 5.3 Cross-check: my quotes vs Reflector

Same assets, same moment, two independent paths:

| Token | Aquarius route implies | Reflector price | delta |
| - | - | - | - |
| CETES | $0.05990 | $0.059811 | 0.15% |
| USTRY | $1.0850 | $1.081622 | 0.31% |
| TESOURO | $0.2279 | $0.227649 | 0.11% |
| XAUM | $3,713 | XAU $3,660.10 | 1.4% |

They agree to well under the AMM fee plus slippage, which says both the Aquarius quotes and the
Reflector feeds are sane — and that a Reflector bound of ±2–3% is a workable guard rail for these
venues. It is also proof that the earlier "10 USDC → 14.4e18 USST" quote is the outlier, not the norm.

### 5.4 Testnet

The testnet DEX feed is live and prices 9 assets, mirroring mainnet values onto testnet SAC addresses
(BTC 45042.98, and the same dollar-stable values as mainnet). Bounding therefore works on testnet —
but the numbers are a mirror of mainnet, not testnet order-book reality, so use them for structural
tests only.

### 5.5 How to use it

- Treat Reflector as a **bound and a conversion rate**, not an execution price: 300 s resolution, a
  median of DEX/CEX sources. Quote from the venue, then validate against `lastprice`.
- Check staleness every call: reject a price whose `timestamp` is older than a few `resolution`
  windows, and keep a per-asset fallback for the 31 unpriced and 8 absent assets.
- For JQQQ/HYB/deRWA there is no oracle. Those need issuer NAV, an allowlist check, and a hard cap.

---

## 6. Hazards, each with evidence

1. **Ticker squatting.** `JQQQ` as a classic asset: 1 holder, 1,510 units. The real fund is a Soroban
   contract with 5,000,001.75 units. Look up by contract ID.
2. **A curated list still contains a bad address.** Soroswap's `tokenList.json` lists `SUSDE` at
   `CACSKWC753QVGC4J6YPDBIR2BEHFVWIAE7CBSS3HOVYMN623QAIQYE2M` — 56 characters, RPC rejects it as an
   invalid contract ID. Validate every address before trusting a list.
3. **Permissioned tokens.** JQQQ exposes `allow_user`, `disallow_user`, `allowed`, `pause`,
   `force_transfer`, `force_burn`, `grant_role`. A user who is not allowlisted cannot receive it. Any
   "buy the Nasdaq fund" flow must check `allowed(user)` and handle transfer refusal as a normal
   outcome, not an error.
4. **Poison quotes.** Aquarius quoted `14,437,421,490,321,328,205` USST for 10 USDC (~10¹⁸ tokens).
   A quote engine that trusts `success: true` would ship that to a user. Bound every quote against
   Reflector (§5) where a feed exists, and against a decimals-aware sanity limit everywhere.
5. **Zero-supply tokens.** HYB is deployed, named, and 100% unissued. A UI that lists "NYLIM US High
   Yield Bond Fund" is advertising something nobody can buy.
6. **Decimals drift.** 7 for SAC-wrapped classic assets, 18 for Centrifuge funds, 9 for gold. Our
   existing USDC math is 7-only.
7. **No testnet aggregator.** Soroswap documents that Aggregator v3 has "no testnet deployment with
   live venues", and Curve is mainnet only. A testnet demo must be composed by us: Aquarius API +
   Soroswap AMM router + SDEX.
8. **Key and rate limits.** Soroswap: `sk_` key server-side only, 1 req/s free, 429 with `Retry-After`,
   retry only 429/503, never re-simulate a built XDR. Aquarius: no key, but be polite — 388 pools and
   statistics endpoints are public.
9. **Mainnet-only assets.** Every stock/fund token in §2 is mainnet-only; there is no testnet JQQQ.
   A testnet product can show live mainnet quotes (read-only, keyless) but cannot settle them.
10. **An oracle is not coverage.** Reflector prices 21 of 52 tracked DEX assets, and none of the eight
   RWA tokens we care most about (§5.2). A "check the oracle" rule silently fails open for exactly the
   assets that need it most; the fallback path has to be explicit.
11. **The oracle lags, and testnet lies politely.** Reflector updates on a 300 s resolution (221–253 s
   observed) and its testnet feed mirrors mainnet numbers onto testnet addresses (§5.4). Fine for
   bounds and tests, wrong as an execution price.

---

## 7. What this means for the build (analysis only)

- **Quoting:** Reflector `lastprice` as a bound and as the USD/PHP/INR/XAU conversion rate, with the
  staleness check and an explicit fallback for the assets it does not cover.
- **Swap path, testnet:** Aquarius `find-path` → `swap_chained` XDR, with SDEX path payments as the
  fallback leg for classic assets, and Soroswap's testnet router for pairs Aquarius does not cover.
  No API key required, so the demo runs for a judge without secrets.
- **Swap path, mainnet:** the Soroswap aggregator API is strictly better than anything we would write
  (6 venues, split routes, one XDR). It costs a key, 10 bps protocol fee (+ our partner fee of 25–300
  bps if we want revenue) and a 180-second XDR window.
- **Yield path:** DeFindex vaults for breadth (one contract shape, many strategies), Blend pools
  directly where we need testnet parity, Precept for a second, isolated lending market.
- **Stocks path:** realistically a read-only showcase on mainnet — CETES, USTRY, TESOURO, USDY, XAUM
  price and route for real; JQQQ can be displayed and its allowlist checked, but not routed.
- **Non-negotiable:** per-token decimals, `allowed()` checks on permissioned tokens, and a price
  sanity bound before any quote reaches a user.

---

## 8. Re-running the verification

```bash
# contract exists + entrypoints (any network)
node -e "const {rpc}=require('@stellar/stellar-sdk');
const s=new rpc.Server('https://soroban-rpc.mainnet.stellar.gateway.fm');
s.getContractMethods('CARVQXFP4JF5ELLXUMQ6DALR346YVGBMQOHB4ENA7SSVXAYABXLBDDC4')
 .then(m=>console.log(m.length, m.slice(0,8).map(x=>x.name).join(' ')));"

# live route, no key needed
curl -s -X POST https://amm-api.aqua.network/api/external/v2/find-path/ \
  -H 'Content-Type: application/json' \
  -d '{"token_in_address":"CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
       "token_out_address":"CAL6ER2TI6CTRAY6BFXWNWA7WTYXUXTQCHUBCIBU5O6KM3HJFG6Z6VXV",
       "amount":"100000000","slippage":"0.01"}'

# ticker vs contract
curl -s "https://horizon.stellar.org/assets?asset_code=JQQQ&limit=20" | jq '.records // ._embedded.records | length'
```

```bash
# Reflector: does the oracle price this asset at all?
node -e "const {rpc,Contract,Account,TransactionBuilder,Networks,scValToNative,Address,xdr}=require('@stellar/stellar-sdk');
const s=new rpc.Server('https://soroban-rpc.mainnet.stellar.gateway.fm');
const src='GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC';
const feed='CALI2BYU2JE6WVRUFYTS6MSBNEHGJ35P4AVCZYF3B6QOE3QKOB2PLE6M';
const call=(fn,args=[])=>s.simulateTransaction(new TransactionBuilder(new Account(src,'0'),{fee:'1000000',networkPassphrase:Networks.PUBLIC}).addOperation(new Contract(feed).call(fn,...args)).setTimeout(30).build());
(async()=>{const d=Number(scValToNative((await call('decimals')).result.retval));
const a=scValToNative((await call('assets')).result.retval);console.log('assets',a.length,'decimals',d);
const j='CAQYPRTX2E6H6BM57QRBYZWP667FPDYDUHMOQXGXM2HA64KO6AISRFEK';
console.log('JQQQ listed:',a.some(x=>x[1]===j));
const p=(await call('lastprice',[xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'),new Address('CAL6ER2TI6CTRAY6BFXWNWA7WTYXUXTQCHUBCIBU5O6KM3HJFG6Z6VXV').toScVal()])])).result.retval;
const v=scValToNative(p);console.log('CETES',Number(v.price)/10**d,'age',Math.floor(Date.now()/1000)-Number(v.timestamp));})()"
```

---

## 9. Sources

- Aquarius addresses & networks, backend API — https://docs.aqua.network/developers/reference/addresses-and-networks,
  https://docs.aqua.network/developers/reference/backend-api
- Soroswap deployed addresses, supported venues, plans — https://docs.soroswap.finance/amm/technical-reference/deployed-addresses,
  https://docs.soroswap.finance/aggregator/supported-amms, https://docs.soroswap.finance/api/plans
- Blend deployments — https://docs.blend.capital/mainnet-deployments, `blend-utils/testnet.contracts.json`
- DeFindex deployments — https://docs.defindex.io/contract-deployments, `stellar-contracts/public/*.contracts.json`
- Precept — https://docs.precept.templarfi.org
- Curve on Stellar — https://news.curve.finance/curve-is-live-on-stellar
- Curated asset list (with the SUSDE defect) — https://github.com/soroswap/token-list
- Reflector deployed oracles (addresses for all 3 feeds, both networks) —
  https://developers.stellar.org/docs/data/oracles/oracle-providers; contract interface read on-chain
  (`decimals`, `resolution`, `assets`, `lastprice`)
- Asset issuance stack — https://developers.stellar.org/docs/tokens/asset-issuance-stack
