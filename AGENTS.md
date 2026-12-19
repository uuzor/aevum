# Agent notes

## Stack
- API: TypeScript/Fastify/Postgres, Node 22+, run with `npm run dev` (port 3001, `PORT` to override).
- Frontend: `web/` (Next.js 16 + Turbopack), `npm run dev` inside `web/`.
- Stellar: testnet, USDC issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`.

## Two package managers, one repo
`web/node_modules` is a **pnpm** tree; the root `node_modules` is **npm**. Browser packages
(`@stellar/stellar-sdk`, `@cavos/kit`) are installed at the root with npm, which Turbopack cannot
see from `web/` unless `web/next.config.ts` sets `turbopack.root` to the repo root. It does. Do not
remove it, and do not try `pnpm add` in `web/`: the tree was built by a different pnpm major and
pnpm refuses to relink it.

## Conventions that bite
- Money is `bigint` stroops. `formatAmount` groups thousands (display only); `toDecimalString`
  is the machine form. An XDR amount must never be the grouped string.
- `process.env.NEXT_PUBLIC_*` must be written literally. `process.env[name]` is not inlined by
  Next and silently falls back to the default in the browser.
- Home is the sign-in surface: `ConnectPrompt` renders the Cavos card and `useCavosSession`
  establishes the API session once per address (a module-level promise, not a ref, so StrictMode
  does not double-sign). `ConnectWalletButton` is Cavos everywhere, including the site header.
- `BalanceCard` is Stellar-only: the number is the connected account's USDC from Horizon
  (`useCavosAdapter()` + `useAccount()`), and its states are the real ones — signed out, reading,
  Horizon error, unfunded account, no USDC trustline. There is no estimate and no demo balance. The
  old EVM states (wrong network, SessionVault savings, faucet) are gone; `RecentActivity` is still
  EVM-backed and is the remaining thing to port.
- Send opens `SendSheet`, which only chooses a rail: `/send` (on-chain) or `/bank` (Gaian payout). `/bank` lives outside the `(pay)` group on purpose — its own layout imports
  `pay.css` and renders no sidebar — and it needs two things the card does not: an API session
  (`signIn(adapter)`) and a Gaian user (`api.ramp.ensureUser()`). KYC state is read back from Gaian;
  nothing is assumed, because there is no webhook.
- Two browser-only traps, both fixed and easy to reintroduce: `fetch` must stay bound
  (`globalThis.fetch.bind(globalThis)`) or it throws "Illegal invocation", and the API only answers
  CORS for origins in `CORS_ORIGINS` — the web host is not `AUTH_DOMAIN`.
- `socialRecovery` and `deviceApproval` in the Cavos config are enclave features that must be
  switched on per environment in the Cavos dashboard first. With them off, requesting them fails
  sign-in with `403 social_recovery_disabled` from `/api/recovery/social/sessions`, before a wallet
  exists. Do not copy those flags from the docs example without enabling them in the dashboard.
- The Stellar network is chosen at runtime and lives in `web/src/aevum/network.ts` only: no other
  module may read `env.horizonUrl`, `env.networkPassphrase` or `env.cavos.network`. Use
  `networkConfig()` in code and `useStellarNetwork()` in components. The choice persists in
  localStorage (`aevum.stellar-network`) and a stored value that is not `enabled` is ignored.
- Every chain cache key carries the network (`queryKeys.*` do it internally). One Stellar address
  exists on both chains, so a key without the network lets a testnet balance answer a mainnet query.
- The backend is network-scoped (`007_network_scope.sql`). `auth_nonces`, `sessions`, `wallets`,
  `withdrawals`, `ramp_users`, `ramp_quotes` and `ramp_orders` all carry `network`; every uniqueness
  constraint and listing index that could span chains includes it. `profiles` stays global on
  purpose — an identity is the same person on both chains.
- The network arrives on `x-aevum-network` (`src/network.ts`, `src/http/network.ts`). Absent means
  testnet; an unrecognised value is a 400, never a default. Only the unauthenticated auth routes read
  the header. Every authenticated route takes the network from the session (`session.network`) and
  never from the header, so a token can only ever read the chain it was minted for.
- The signed challenge names the chain (`Network: Stellar Testnet`). A nonce is stored with its
  network and looked up by it, so a signature collected for one chain is unknown to the other rather
  than being a mismatch report. The JWT carries `net` and `requireLiveSession` checks it against the
  session row.
- Switching networks in the UI clears the session (`setStellarNetwork`), so a token for one chain is
  never sent alongside a header for the other.
- Mainnet is still `enabled: false` in `web/src/aevum/network.ts`: the plumbing is in place, but
  turning it on is a separate decision (it needs real funds, a funded issuer and vendor keys).
- The Cavos app id is `e1f5ce79-be89-4fe9-ae54-c29bdaf2bcc2` (dashboard name "Aevumdrops"), set in
  `web/.env.local` as `NEXT_PUBLIC_CAVOS_APP_ID`. `CavosProvider` is mounted in
  `web/src/app/providers.tsx`; `useCavosAdapter()` turns the provider's wallet into a `WalletAdapter`.
  Email sign-in is `openModal()`, not `login()` — `login()` only takes OAuth providers.
- `/send` is the Stellar transfer, in one page with five states and no sidebar: token, address,
  amount, review, sent. The token list is the account's own balances, so it offers exactly what this
  wallet can move — native XLM plus every trustline, USDC first. XLM's spendable amount is the
  balance minus `nativeReserve(subentryCount)` minus the fee, because the account cannot send that
  reserve away. It reads the account and fee stats from Horizon, preflights with `assertCanSpend`
  and `assertDestinationCanReceive`, signs through the wallet adapter and links
  the hash on stellar.expert. It needs no API session: a payment is Horizon and a signature. The
  validation the page does on its own is only about shape — a valid `G…` address, not your own,
  seven decimals at most, not more than the spendable balance.
- The write path is `submitTransfer` in `web/src/aevum/stellar/transfer.ts`, and the page's mutation
  is a thin wrapper over it. That is deliberate: an address that is not on the ledger has to be
  *created*, not paid (`op_no_destination` otherwise), so the branch has to live where a script can
  reach it. Rules it enforces: creation needs XLM only, at least `MIN_ACCOUNT_BALANCE` (1 XLM, two
  base reserves), and a token sent to an unopened address is refused before anything is signed, with
  "send it XLM first". The page preflights the same case early (`useAccount(destination)`), shows a
  "new account" note on the address and amount steps, blocks a token to an unopened address with a
  "Send XLM instead" switch, and says "Account created" afterwards. `npm run send:smoke` covers all
  four rows, including the create, against testnet.
- The balance card has two faces and the icon button in its header flips them: the balance, and the
  net flow charted from the same payments the activity feed lists. Do not drop the flip — it is the
  only place net flow is shown.
- The token list under the balance card is `TokenList`, with two tabs. Tokens: one row per balance
  Horizon returns, native first, then USDC, then the rest by code; identity (logo, name, issuer
  domain) left, amount and money right as `unit price · value`. Stocks: `StocksPanel`, which exists
  to answer the question, not to list anything — see the next bullet.
- Prices come from `useTokenPrice` (`web/src/aevum/queries/usePrices.ts`), which quotes ten units of
  the asset for USDC through Stellar path finding — the DEX rate, not an oracle. USDC is the unit, so
  it is 1 by definition; an asset with no path says "no quote" and is not an error (`retry: false`).
- The `+` in the list header opens `AddTokenSheet`. It opens on a hardcoded catalog, not on a search
  box: `VERIFIED_ASSETS` is the list of tokens worth adding, each with its logo, name and voucher
  domain, so nobody has to find an issuer address by hand. Rows verified on the other network stay in
  the list greyed out with a `mainnet` tag instead of hiding, so the catalog looks the same
  everywhere. Search a code and Horizon returns every issuer using it — each row showing the issuer's
  short address and a hue derived from the issuer, because on testnet all twenty-five "AQUA" issuers
  are impostors and a row that looks like its neighbour is a trap. `CODE:ISSUER` pasted in the box
  pins a token nobody holds yet.
- Pins live in `web/src/aevum/watchlist.ts` under `aevum.watchlist.v1` as `{ code, issuer }` pairs —
  localStorage, no server, no session. A pinned row carries `Pinned ·` and an `—` balance because the
  chain, not this list, decides what you hold; it never renders a number. A row for a token already
  held shows `Held` rather than an add button.
- Styling trap worth remembering: `.pay button` resets border and background at 0,1,1, so any button
  rule inside the app has to be written at least as `.pay-x button` (`.pay-filters button`,
  `.pay-chips button`). A bare `.pay-chip` class silently loses its outline.
- **A code is not an identity.** `web/src/aevum/stellar/catalog.ts` matches on `code + issuer` against
  issuers verified by `home_domain` and `stellar.toml`, and everything else renders as "Unverified"
  in amber. This is not decoration. The catalog holds twelve mainnet tokens — USDC and EURC
  (Circle), PYUSD (`token-metadata.paxos.com`), MGUSD (`mgusd.moneygram.com`), AUDD (`audd.digital`),
  GYEN (`stablecoin.z.com`), USDY (`ondo.finance`), CETES/USTRY/TESOURO (all `etherfuse.com`), BENJI
  (`franklintempleton.com`) — plus AQUA (`aqua.network`) and testnet USDC. A fund earns its row by two
  tests, not one: its issuer's toml names it, and the DEX returns a quote for 10 units against USDC.
  EUROB passes the first and fails the second (the quote implies ~$0.03 for a euro bond fund), so it
  stays out; MGUSD passes the first and has no quote yet, which the row shows as "no quote".
- `proof: 'toml'` means the issuer's account publishes a `home_domain` whose `[[CURRENCIES]]` block
  names both the code and the issuer address; `proof: 'known'` means the domain merely names the
  account, which is only true of testnet USDC (`centre.io` lists Circle's mainnet account, not
  `GBBD47IF…`). Sorting by trustlines is not a substitute: the EURC issuer with the most accounts
  (12,819, `mykobo.co`, org "MYKOBO") is not Circle's, and Circle's own toml names `GDHU6WRG…`. When
  `circle-assets.com`, `goldmansachs.ripplebank.si` and `blackrock.com.se` all ship working tomls, the
  only check that means anything is reading the issuer's block and comparing the address.
- **Swaps have one write path too.** `web/src/aevum/stellar/swap.ts` exposes `quoteSwap` (path
  finding, never the order book), `buildSwap` (unsigned envelope) and `submitSwap` (quote, preflight,
  sign, submit, then read the fill back from the ledger's operations). `submitSwap` pins the
  destination to the source — a swap is a path payment to yourself, and a caller that passes its own
  destination is gifting the output. It also quotes internally instead of trusting a caller's quote,
  so the envelope signed is priced at submit time; `destMin` is what protects the user, not the
  number on screen. `useExecuteSwap` calls it, so the hook and `npm run swap:smoke` run the same code.
- The fill comes from `/transactions/{hash}/operations`, not from a balance delta: a balance delta on
  the received side is wrong when XLM is received, because the fee is paid in XLM too. Proven on
  testnet — `npm run swap:smoke` prints seven PASS lines with hashes, covering both directions, the
  1%-rounded-down floor, no-route, a missing trustline, `op_under_dest_min` and the same-asset guard.
- Testnet's book is asymmetric and stale: 10 XLM bought 22.2944504 USDC while 5 USDC bought
  43.2504226 XLM, so the two directions print rates ~19x apart and a round trip appears profitable.
  Path finding is eating resting offers that nobody has cleared; the engine follows the quote, and
  the swap screen has to show a rate and a USD value or those numbers look like a bug.
- **The swap screen is `/swap`**, in the pay shell's nav, and it quotes while signed out —
  path finding is public, so the rate is visible before anyone connects. The pay side accepts typed
  amounts capped at what the account can actually spend (`balance - reserve - 2 fees`); the receive
  side is read-only, because typing into it would need strict-receive paths. The floor for the
  transaction is 1% (`SLIPPAGE_BPS = 100`), set on that page and not on the engine.
- **MAX must leave fee headroom, not just the reserve.** A MAX that spends down to exactly
  `balance - reserve - 1 fee` leaves the account unable to pay for the next transaction: it happened
  on testnet (the payer ended with exactly 1.5 XLM against a 1.5 XLM reserve and could not transact
  until it was funded). The page subtracts two fees for that reason.
- The widget's state machine is ordered on purpose: sign-in, then same-asset, then amount, then
  funds, then a **missing receive trustline** (which renders as "Add EURC trustline" and calls
  `useAddTrustline`, because a swap into an asset you have no trustline for would fail after thanks),
  then no route, then the quote, then submit. The CTA label *is* the reason it is disabled; there is
  no generic "Swap" button that fails when clicked.
- An asset outside `catalog.ts` gets an amber banner naming it, and the swap stays possible. That is
  the product decision: verified assets are highlighted, unverified ones are allowed and labelled,
  never silently blocked.
- **Any browser click-through of a write flow needs a temporary signer**, because the committed app
  signs only through Cavos. The pattern used once: a dev-only `POST /api/dev-sign` that signs with
  `secrets/stellar-payer.json`, plus a dev branch in `useCavosAdapter` — then delete both. Nothing of
  that is committed; the swap page in `main` signs only through the wallet.
- **A swap is a path payment to yourself, so the feed has to say so.** `history.ts` keeps the two
  legs (`path.sent` / `path.received`, amounts and assets) and sets `swap` when `from === to`. The row
  then reads "Swapped X → Y", the amount column shows the leg that landed, and a path payment to
  someone else reads as a cross-asset send. Activity has a **Swaps** filter; Sent and Received exclude
  swaps, because a swap both leaves and arrives and counting it as either misstates half of it.
- **Net flow counts only the dollar leg.** `usdcFlow` in `BalanceCard` adds the received leg and
  subtracts the sent leg when they are USDC, so selling USDC for XLM reduces the flow by the dollars
  that left instead of adding the XLM that landed. Cross-check: the flow total and the on-chain USDC
  balance agree exactly (22,581.689233) for the testnet payer.
- `npm run swap:smoke` now also asserts that the swap it just submitted comes back from
  `listPayments` classified as a swap with `10 XLM` sent and the exact USDC received.
- Root `npx tsc --noEmit` already fails on `web/**` (TS2835, extensionless imports under nodenext,
  via the smoke scripts that import web modules). Web code is typechecked with `cd web && npx tsc
  --noEmit`; that is the check that must pass.
- There is exactly one tokenized equity product on Stellar, and nothing here can hold or trade it.
  JQQQ is the Janus Henderson Nasdaq-100 Index Fund, issued through Centrifuge as a Soroban token
  (`CAQYPRTX2…ISRFEK`, 18 dp, 5,000,001.75 units outstanding, on-chain name
  `JanusHendersonNASDAQ-100IndexFund`). It has no classic issuer, so no trustline and no order book;
  it ships `allow_user`/`disallow_user`/`pause`/`force_transfer`, so an account must be approved
  before it can receive one; and nothing prices it — Aquarius answers `400 does not exist` and
  Reflector has no feed for it. Every other stock ticker (TSLA, AAPL, NVDA, MSFT, AMZN, SPY, QQQ,
  COIN, MSTR) is an impostor issuer: `nasdaqstellar.org` serves a certificate for another host,
  `blackrock.com.se` does not resolve, `xstocks.xai.trading` names itself as its own organisation,
  and the books we sampled have asks and no bids. Tokenized equities do trade on Solana, Ethereum,
  Arbitrum and Base (xStocks) and Avalanche (Dinari), none of which settle on Stellar. What Stellar
  does have, and what the catalog now offers, is funds: BENJI, USDY and the three Etherfuse
  sovereign-debt bonds. The Stocks tab explains all of this instead of inventing rows.
- The header's account control is `AccountMenu`: a sign-in button while signed out, and once signed in
  a menu with the Cavos identity (name, then email), the XLM that is actually spendable (balance minus
  the reserve), the address with a copy button, and sign out. It is the only sign-out in the app.
- `/receive` is token first, then address. Step one lists what the address can receive: XLM, the
  network's USDC even when the trustline is missing, and every other line the account already holds.
  Picking a token is what gates the QR: a token the account has no trustline for shows an "add trustline"
  card instead, and the QR only appears once that line is on the ledger, so nobody sends a token into a
  wallet that cannot hold it. The trustline write is `useAddTrustline` → `buildTrustlineChange` →
  `signAndSubmit`, the same path the send screen uses; its success invalidates the account query, which
  is what flips the gate open. The QR is `qrcode.react` and encodes the raw `G…` address alone — no
  `web+stellar:` URI and no asset — because every Stellar wallet scans a bare address; the selected token
  is carried by the copy around the code, not by the code. The page also names the other receive failure:
  an account that is not on the ledger yet (no reserve). Receiving is not in the sidebar; it is reached
  from the balance card.
- `/activity` and the home `Recent` card read one source: `usePaymentHistory` (Horizon
  `/payments` for the address), newest first, grouped into local day buckets by `groupByDay` and
  drawn by `HistoryRow` from `web/src/components/pay/HistoryRow.tsx`. Filters are All / Sent /
  Received, and `Load older payments` walks the cursor. The page settles states in this order —
  signed out, reading, unreadable account, unfunded account, payment-scan error, empty, rows —
  and checks "not on the ledger" before the payment scan, because Horizon 404s that scan and
  react-query then retries it: without the early check a fresh address sits on "Reading…".
- The old activity pipeline in `web/src/lib/pay/live.ts` (wagmi, `eth_getLogs`, tUSD8) is dead:
  nothing on the Pay pages reads `txns` from `usePay()` any more. `/savings` is the one page still
  written against that store. Do not build new screens on it.
- `.pay button` in `pay.css` is a reset that is one class heavier than a single-class button rule,
  so a component button loses its fill and padding to it. `pay-ib` and `pay-connect-btn` both
  restate what the reset takes (`button.pay-connect-btn`, `button.pay-connect-btn.sm`). Check any
  new bare-text button against that first.
- Cavos has no name service. `@cavos/kit` exposes no username, handle or address book, and the only
  "name" in the docs is Telegram's `name`/`preferred_username` OIDC claim — an identity hint, never
  something that resolves to an address. An `@name` therefore needs our own registry (`profiles`) or
  Stellar federation (SEP-2 `name*domain` via `FEDERATION_SERVER` in `stellar.toml`); do not wait for
  the kit to grow one.
- `/auth/verify` accepts two schemes. Classic wallets: **SEP-53**
  (`sha256("Stellar Signed Message:\n" + msg)`), signed by the account key. Cavos: `scheme: "cavos"`,
  payload `"Cavos Signed Message:\n<byte len>\n" + msg`, signed by a **control key** that must carry
  weight on the account. A wallet that signs raw bytes authenticates under neither.
- Next 16 dev needs `allowedDevOrigins` for the runtime proxy host, or nothing hydrates.

## Swap fees (Aquarius provider-fee collector)
- A classic `pathPaymentStrictSend` cannot charge a fee, so an SDEX-only swap earns nothing. Fees
  come from Aquarius: `web/src/aevum/stellar/aquarius.ts` routes through their AMMs and a
  provider-fee collector — a contract deployed once per network from their factory (testnet
  `CCXU6S2P…`, mainnet `CA4Q2T6…`, both preset in `@aquariusdefi/sdk` 0.8.3).
- `web/src/aevum/stellar/route.ts` is the only chooser: it quotes the SDEX path and the Aquarius
  route, compares **net** outputs in stroops, and returns `engine` plus `fee`. `quoteRoute` /
  `submitRoute` are what `useSwapQuote` / `useExecuteSwap` call; nothing else picks an engine.
- An Aquarius quote with `providerFee` is already net of the fee (measured exactly on testnet: 50
  XLM → 24.4363990 gross, 24.3630898 net, 0.0733092 fee = 30 bps). `feeOn()` inverts that with a
  ceiling so the fee on screen is never understated by a stroop.
- Its auth entries are `sorobanCredentialsSourceAccount`, so the wallet only signs the envelope. That
  is why a Cavos account works with the SDK's wallet-shaped `Signer` (`publicKey()` + `sign(xdr)`):
  no `secret()`, no detached auth entry. `signAuthEntry` is only needed by limit orders.
- Config: `NEXT_PUBLIC_AQUA_FEE_COLLECTOR` (unset = SDEX only, fee 0), `NEXT_PUBLIC_AQUA_FEE_BPS`
  (default 30, capped at 200), `NEXT_PUBLIC_SWAP_ENGINE` (`best` | `aquarius` | `sdex`). A
  collector's `fee_destination` is immutable and its `maxFeeFraction` is fixed at deploy, so keep
  the bps at or below the cap.
- Deployed testnet collector `CA45VG7POG7ILYFI72WU6DNTBP5LEC7ELJCOBC7IR2ROUFYR27JD2WXW`, paying the
  repo payer `GCZLMO2D…`, cap 0.3%. Operate it with `npm run collector:deploy|status|claim`.
- Testnet SDEX prices are off-market (2.23 USDC/XLM against Aquarius's 0.49), so `best` never picks
  the fee leg there; `web/.env.local` pins `aquarius` for that reason. Mainnet should run `best`.
- Price impact is measured against an SDEX mid (`useTokenPrice`), so it is suppressed on the Aquarius
  leg: mixing venues there reports a venue spread as a bad fill.
- Known gap: Activity reads Horizon `/payments`, and a Soroban swap is not one, so an Aquarius swap
  reaches no feed yet. The receipt and its explorer link are the record; accrued fees are
  `npm run collector:status`.

## The batch-pay contract
- `contracts/batch-pay` is the only contract; testnet `CBPNCFRPO6G2FSPKN6H4JKYNWDOG4SY5CCYJ7PZ362JW4Q6UIWK6SD76`,
  30 bps, ceiling 200. `npm run contracts:deploy|smoke`, `Contracts.md` is the reference.
- It exists for the **fee**, not for batching: a classic transaction already carries N `payment`
  operations, one signature, one base fee, and it shows up in the activity feed. Use
  `Operation.payment[]` for a user paying several addresses; use the contract when a merchant or the
  API is settling and the 30 bps is the product. Do not route user sends through it.
- Contract struct args are ScMaps with **symbol** keys in canonical (alphabetical) order.
  `nativeToScVal(obj, {type: 'map'})` produces string keys and the host answers
  `Error(Value, UnexpectedType)`.
- Build the wasm with `npm run contracts:build`: it targets `wasm32v1-none` and sets
  `STELLAR_CLI_VERSION=30.0.0`, without which `soroban-sdk` 30's build script exits with "requires
  stellar-cli v30.0.0+".
- The Rust toolchain is not part of the Node install. If `cargo` is missing, the contract cannot be
  built or tested, and that is a toolchain gap, not a code failure.

## Vault contract
- `contracts/vault` — deposit/withdraw/rebalance/fees, 17 tests, wasm builds at ~36KB.
- NAV is tracked `Idle` + venue `value_of`, never `token.balance(this)`: that is what defeats the
  donation/inflation attack, and the test asserts it.
- `rebalance` is permissionless and atomic: it executes the list then re-checks buffer,
  concentration, venue capacity and APR floor, reverting the whole list if any invariant breaks.
- Fees mint shares (management per second on NAV, performance above a persisted high-water mark).
  No `upgrade`, no `sweep`, no `withdraw_to` — the admin can only change policy.
- Venue interface: `deposit/withdraw/value_of/capacity/supply_apr`. The vault pre-authorises a
  venue's withdraw with `authorize_as_current_contract`, because the vault is a contract earlier in
  the call stack; deposits need no auth escalation (vault transfers, venue verifies its balance).
- `contracts/blend-adapter` talks to a real Blend v2 pool: `submit` with a `Request`, positions read
  back from the pool after every call rather than trusted from the request.
- Gotchas, each of which cost a cycle: `Positions` is a struct of three maps (`liabilities`,
  `collateral`, `supply`), not a flat map; `bstop_rate` is 1e7-scaled, not bps; `submit` requires
  `spender.require_auth()` plus a pre-authorised nested `transfer`.
- `npm run vault:smoke` deploys both to testnet against Blend's pool `CCEBVDYM…` (XLM reserve) and
  proves deposit → rebalance → withdraw. Testnet occasionally rejects the first submission of a
  fresh contract with no diagnostic events (footprint race); the script retries once, which is safe
  because a Soroban tx is atomic.
- Testnet pool is ~98% utilised, so its APR is ~254% — a stress case, never a forecast.

## Vault (tiers)
- `VAULT.md` is the spec: three vaults over one Blend-family adapter, differing only in policy.
- Measured 2026-12-16: only four USDC venues are quotable — Blend Fixed 0.0008% ($11.5M free),
  Blend Etherfuse 0.045% ($4.7k), Precept 0.000% ($50.8k, unaudited), YieldBlox 3.034% ($17.3k free,
  66% utilised, no audit, no stated status). Everything else is dead, not a lender, or a different
  asset.
- The binding constraint is venue free liquidity, not demand: Growth (70% YieldBlox) caps at half of
  YieldBlox's free liquidity, ~$8.7k today. Say this before anyone builds a screen that implies scale.
- EURC and XLM legs are excluded from a USDC vault: price exposure a dollar NAV cannot hedge, and
  $263/$4.8k of free liquidity.

## Yield (read-only engine)
- `web/src/aevum/yield/` is rate model + venue adapters + risk labels + router; `YIELD.md` is the
  measured reference and `npm run yield:smoke` re-measures it.
- `config.util` on a Blend-family reserve is a **target** utilisation, not the current one. Current
  utilisation is `dSupply·dRate / (bSupply·bRate)`. Suppliers earn `borrowRate × utilisation ×
  (1 − bstop_rate)`; read it the naive way and an empty pool looks like it pays 0.7%.
- Live state as of 2026-12-16: Blend Fixed 0.0009% APY on $11.5M supplied / $21k borrowed, Blend
  Etherfuse 0.045% on $5.5k, Precept 0.0000% on $51k. DeFindex vaults are deployed but never
  initialised (`Error(WasmVm, MissingValue)`), the testnet Blend pool has a config and no reserves,
  Curve's USD3 pool (`CCCIPCJD…`) is live but pays fees on volume, which the chain does not expose as an APR, and Spectra has no Stellar deployment.
  Do not quote a venue that has not answered, and re-probe an id before writing it down: I once
  recorded Curve's pool as checksum-invalid when the fault was my own transcription.
- Execution (`submit`/`supply`) is deliberately unwritten: there is no venue with liquidity to test
  it against, and a signing path that has never run is worse than none.

## Verification habits
`npx tsc --noEmit` in `web/` and at the root; `npm run auth:smoke`, `npm run wallets:smoke`,
`npm run ramp:smoke`, `npm run send:smoke`, `npm run swap:smoke`, `npm run aqua:smoke` and
`npm run db:smoke` at the root, and `npm run contracts:test` for the contract. `send:smoke` imports
the web modules themselves, which is why it runs through `scripts/ts-resolve.mjs`: Node does not
resolve the extensionless imports that Next does.
Live proofs are expected: testnet Horizon reads, real ledger numbers, not mocks.

## Merchant pay, scanner and saved payout accounts
- Scan is one entry point: `web/src/aevum/pay/scan.ts` classifies a payload and returns a route.
  `G…` → `/send?to=`, `web+stellar:pay?…` → `/send?to=&amount=&memo=`, an EMVCo code
  (`000201…`) → `/pay?qr=`, anything else is refused in the sheet. `ScanSheet` starts the camera
  only on a tap, decodes with `BarcodeDetector` when it exists, and always offers paste and image
  upload — desktop and a denied permission are the normal case, not the exception. The header
  button that opens it lives in `PayShell`.
- `/pay` (in the `(pay)` group) is the merchant screen: `POST /ramp/quote { qrString, amount? }`
  → `POST /ramp/orders { quoteId }` → sign the XDR → `POST /ramp/orders/:id/verify`. It quotes on
  a button press, not on every keystroke, because each quote is a vendor call and dies in 120s;
  an expired rate disables the pay button instead of letting a stale number reach a signature.
- The vendor's quote really carries `qrInfo.beneficiaryName`, `qrInfo.accountNumber` and
  `qrInfo.detailedQrInfo.bankName` (verified live). The pay screen shows them: a decoded name is
  the payer's only defence against a swapped code.
- Saved beneficiaries: `008_payout_accounts.sql`, `src/db/repositories/payout_accounts.ts`,
  `listPayoutAccounts` / `savePayoutAccount` / `removePayoutAccount` /
  `makePayoutAccountDefault` in `src/ramp/service.ts`, routes under `/ramp/payout-accounts`.
  `sellQuote` takes `payoutAccountId` **or** the raw trio via `resolveDestination`; a foreign id
  is a 404 so ids cannot be probed.
- **The full account number never leaves the database on a read route.** Every view masks it to
  `•••• 1234`, including the quote and order payloads. `scripts/offramp_smoke.ts` asserts the
  mask, so do not "restore" the raw number to make an old assertion pass.
- `scripts/payout_accounts_smoke.ts` covers ownership, masking, the single-default rule and an
  upsert a double submit cannot duplicate.
- Known drift, older than this work: root `npx tsc --noEmit` reports nine errors in
  `scripts/send_smoke.ts` and `scripts/swap_smoke.ts` — `Asset.getIssuer()` is `string |
  undefined`, and `TransferResult`/`SwapResult` are read for `hash`/`ledger` that the web types no
  longer expose at the top level. `src/` and `web/` are clean, and those two scripts still fail
  typecheck at the commit this was written on.
- Light/dark lives on `<html data-pay-theme>` and nowhere else: `src/app/layout.tsx` runs an
  inline script before paint (stored choice, else `prefers-color-scheme`), `pay.css` keys the light
  palette off `[data-pay-theme="light"] .pay`, and `setTheme` in `src/lib/pay/store.tsx` writes the
  attribute plus `localStorage["aevum-pay-theme"]`. The header toggle is `components/pay/ThemeToggle.tsx`.
  Do not put `data-theme` back on the `.pay` wrapper: pages without the pay shell (`send`, `bank`,
  `receive`) have no store to read it from and would stay dark.
  `<html>` carries `suppressHydrationWarning` for that attribute alone; removing it brings back a
  real React mismatch warning.
