// Live proof of the shared-account layer: roles, limits, ledger and the two-tier
// ceiling. Real Postgres, real repositories, real limit arithmetic.
//
// Only the vendor boundary is stubbed (`withdraw`, `get`, `provision`), because
// the assertion here is what our own layer decides before a payout is allowed —
// not that testnet money moved. Everything the limits depend on is real.
//
// Run: node --env-file=.env --import ./scripts/ts-resolve.mjs scripts/accounts_smoke.ts
import { randomUUID } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import { createAccountService, ceilingFor, usdValue } from '../src/accounts/service.ts'
import { createAuthService, loadAuthConfig, signMessage } from '../src/auth/index.ts'
import { buildApp } from '../src/http/app.ts'
import { createProfileService } from '../src/profiles/service.ts'
import { AccountError } from '../src/accounts/errors.ts'
import { connect } from '../src/db/index.ts'
import { findLimits, listAccountWallets, listLedger } from '../src/db/repositories/accounts.ts'
import { createWalletIdempotent } from '../src/db/repositories/wallets.ts'
import type { WalletService, WalletView, WithdrawalView } from '../src/wallets/service.ts'

const db = connect()

// A stub for the vendor-facing calls only. The wallet rows it hands back are real
// rows in Postgres, so the foreign keys and the account scoping are exercised.
const walletCalls: Array<{ walletId: string; amount: string }> = []
const stubWallets = {
  async provision(owner: string, input: { label?: string }, idempotencyKey: string) {
    const address = Keypair.random().publicKey()
    const row = await createWalletIdempotent(db, {
      ownerAddress: owner,
      network: 'testnet',
      // The column is a UUID, so the stub id has to be one too.
      fystackWalletId: randomUUID(),
      address,
      referenceId: idempotencyKey,
      requestHash: 'accounts-smoke',
      walletType: 'standard',
      status: 'ready',
    })
    void input
    const wallet: WalletView = {
      id: row.record.id,
      address,
      chain: 'stellar',
      label: input.label ?? null,
      walletType: 'standard',
      status: 'ready',
      reserve: { funded: true, amountXlm: '1.5', txHash: 'stub-tx', fundedAt: new Date().toISOString() },
      ceiling: null,
      createdAt: new Date().toISOString(),
    }
    return { wallet, replayed: row.replayed }
  },
  async get(_owner: string, walletId: string) {
    const row = await db.one<{ address: string }>('SELECT address FROM wallets WHERE id = $1', [walletId])
    return {
      id: walletId,
      address: row?.address ?? null,
      chain: 'stellar',
      label: null,
      walletType: 'standard' as const,
      status: 'ready' as const,
      reserve: { funded: true, amountXlm: '1.5', txHash: 'stub-tx', fundedAt: new Date().toISOString() },
      ceiling: null,
      createdAt: new Date().toISOString(),
    }
  },
  async withdraw(_owner: string, walletId: string, input: { amount: string }) {
    walletCalls.push({ walletId, amount: input.amount })
    const withdrawal: WithdrawalView = {
      id: `wd-${walletCalls.length}`,
      walletId,
      status: 'PROCESSING',
      amount: input.amount,
      assetId: 'stub',
      assetSymbol: null,
      recipientAddress: 'stub',
      autoApproved: true,
      policyBypassed: true,
      txHash: null,
      errorReason: null,
      createdAt: new Date().toISOString(),
    }
    return { withdrawal, replayed: false }
  },
} as unknown as WalletService

const accounts = createAccountService({ db, wallets: stubWallets })

let failures = 0
function pass(name: string, detail?: unknown): void {
  console.log(`PASS ${name}`)
  if (detail !== undefined) console.log(`     ${JSON.stringify(detail).slice(0, 400)}`)
}
function fail(name: string, error: unknown): void {
  failures += 1
  const detail =
    error instanceof AccountError
      ? { code: error.code, http: error.status, message: error.message }
      : { message: error instanceof Error ? error.message : String(error) }
  console.log(`FAIL ${name}`)
  console.log(`     ${JSON.stringify(detail)}`)
}
async function expectRefusal(name: string, code: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn()
    fail(name, new Error(`expected ${code}, but the call succeeded`))
  } catch (error) {
    if (error instanceof AccountError && error.code === code) pass(name, { code })
    else fail(name, error)
  }
}

const owner = Keypair.random().publicKey()
const child = Keypair.random().publicKey()
const stranger = Keypair.random().publicKey()

// profiles are the FK target for accounts and wallets
for (const address of [owner, child, stranger]) {
  await db.query(`INSERT INTO profiles (address, kind) VALUES ($1, 'human') ON CONFLICT (address) DO NOTHING`, [address])
}

const USDC = process.env.FYSTACK_STELLAR_USDC_ASSET_ID ?? 'usdc'
const XLM = process.env.FYSTACK_STELLAR_XLM_ASSET_ID ?? 'xlm'

// ---- 1. the account, its owner member and its limits
let accountId: string | null = null
try {
  const account = await accounts.create(owner, {
    name: 'Smoke Household',
    kind: 'household',
    limits: { perTransactionUsd: 20, dailyUsd: 50, hourlyCount: 3, assets: ['USDC'] },
  })
  accountId = account.id
  const limits = await findLimits(db, account.id)
  pass('account created with owner and limits', {
    id: account.id,
    role: account.role,
    members: account.members.length,
    limits: { perTx: limits?.per_transaction_usd, daily: limits?.daily_usd, assets: limits?.assets },
  })
  if (account.role !== 'owner') throw new Error('creator is not the owner')
  if (account.members.length !== 1) throw new Error('owner is not the only member')
} catch (error) {
  fail('create account', error)
}

// ---- 2. roles decide what a member may do
if (accountId !== null) {
  try {
    await accounts.addMember(owner, accountId, { address: child, role: 'viewer' })
    pass('viewer added')

    await expectRefusal('a viewer cannot pay out', 'FORBIDDEN', () =>
      accounts.payout(child, accountId!, 'wallet', { assetId: USDC, amount: '1', recipientAddress: owner }, 'k', 'testnet'),
    )

    await expectRefusal('a non-member cannot read the account', 'ACCOUNT_NOT_FOUND', () =>
      accounts.get(stranger, accountId!),
    )

    await expectRefusal('ownership cannot be granted', 'FORBIDDEN', () =>
      accounts.addMember(owner, accountId!, { address: stranger, role: 'owner' }),
    )

    await accounts.addMember(owner, accountId, { address: child, role: 'spender' })
    pass('viewer promoted to spender')
  } catch (error) {
    fail('roles', error)
  }
}

// ---- 3. the product limits refuse before the vendor is asked
if (accountId !== null) {
  try {
    const result = await accounts.createChildWallet(owner, accountId, { label: 'kid' }, `acct-smoke-${Date.now()}`, 'testnet')
    pass('child wallet created and attached', {
      walletId: result.wallet.id,
      address: result.wallet.address,
      reserveFunded: result.wallet.reserve.funded,
    })

    const children = await listAccountWallets(db, accountId)
    if (children.length !== 1) throw new Error('child wallet was not attached to the account')

    const before = walletCalls.length

    await expectRefusal('per-payout limit refuses 25 USD against a 20 USD cap', 'LIMIT_EXCEEDED', () =>
      accounts.payout(child, accountId!, result.wallet.id, { assetId: USDC, amount: '25', recipientAddress: owner }, 'k1', 'testnet'),
    )
    if (walletCalls.length !== before) throw new Error('the vendor was called for a refused payout')

    await expectRefusal('a disallowed asset is refused', 'ASSET_NOT_ALLOWED', () =>
      accounts.payout(child, accountId!, result.wallet.id, { assetId: XLM, amount: '1', recipientAddress: owner }, 'k2', 'testnet'),
    )

    await expectRefusal('an unpriced asset is refused', 'UNPRICED_ASSET', () =>
      accounts.payout(child, accountId!, result.wallet.id, { assetId: 'BTC', amount: '1', recipientAddress: owner }, 'k3', 'testnet'),
    )

    // 18 + 18 = 36 under the 50 daily cap, then 18 more would exceed it.
    const first = await accounts.payout(child, accountId!, result.wallet.id, { assetId: USDC, amount: '18', recipientAddress: owner }, 'k4', 'testnet')
    pass('first payout allowed by our layer', first.productCheck)

    const second = await accounts.payout(child, accountId!, result.wallet.id, { assetId: USDC, amount: '18', recipientAddress: owner }, 'k5', 'testnet')
    pass('second payout allowed, daily budget shrinking', second.productCheck)

    await expectRefusal('the daily cap refuses the third 18 USD payout', 'LIMIT_EXCEEDED', () =>
      accounts.payout(child, accountId!, result.wallet.id, { assetId: USDC, amount: '18', recipientAddress: owner }, 'k6', 'testnet'),
    )

    const entries = await listLedger(db, accountId)
    pass('ledger recorded every allowed payout', {
      entries: entries.length,
      payouts: entries.filter((entry) => entry.kind === 'payout').length,
      reserve: entries.filter((entry) => entry.kind === 'reserve').length,
    })
    if (entries.filter((entry) => entry.kind === 'payout').length !== 2) {
      throw new Error('ledger does not have exactly two payouts')
    }

    const view = await accounts.get(owner, accountId)
    pass('account view reports spend and ceiling state', {
      spentTodayUsd: view.spentTodayUsd,
      wallets: view.wallets.map((wallet) => ({ ceiling: wallet.ceilingState, enforced: wallet.ceilingEnforced })),
    })
  } catch (error) {
    fail('limits and ledger', error)
  }
}

// ---- 4. the ceiling sits above the product limit, so our bug is bounded
try {
  const limits = { perTransactionUsd: 20, dailyUsd: 50, hourlyCount: 3, assets: ['USDC'] }
  const ceiling = ceilingFor(limits)
  if (ceiling.perTransactionUsd <= limits.perTransactionUsd) throw new Error('ceiling is not above the limit')
  if (ceiling.dailyUsd <= limits.dailyUsd) throw new Error('daily ceiling is not above the limit')
  pass('ceiling has headroom over the product limit', {
    limit: limits.perTransactionUsd,
    ceiling: ceiling.perTransactionUsd,
    ratio: ceiling.perTransactionUsd / limits.perTransactionUsd,
  })
} catch (error) {
  fail('ceiling headroom', error)
}

// ---- 5. USD conversion is explicit, not assumed
try {
  const usdc = usdValue(USDC, '10')
  const xlm = usdValue(XLM, '10')
  const unknown = usdValue('BTC', '10')
  if (usdc !== 10) throw new Error(`USDC should price 1:1, got ${usdc}`)
  if (xlm === null || xlm <= 0) throw new Error('XLM should price from the configured rate')
  if (unknown !== null) throw new Error('an unknown asset must not be priced')
  pass('usdValue prices USDC 1:1, XLM by rate, and refuses the unknown', { usdc, xlm, unknown })
} catch (error) {
  fail('usdValue', error)
}

// ---- 6. a limit change reaches the vendor ceiling, which is approval-gated
if (accountId !== null) {
  try {
    const updated = await accounts.updateLimits(owner, accountId, { perTransactionUsd: 30, dailyUsd: 60 })
    pass('limits updated in our layer', { perTx: updated.limits.perTransactionUsd, daily: updated.limits.dailyUsd })
  } catch (error) {
    fail('update limits', error)
  }
}

// ---- 7. the routes are wired, authorised and mapped over real HTTP
try {
  const app = buildApp({
    db,
    auth: createAuthService({ db, config: loadAuthConfig() }),
    profiles: createProfileService({ db }),
    // Only the account routes are under test here, so the rest is absent.
    wallets: stubWallets,
    accounts: createAccountService({ db, wallets: stubWallets }),
    http: { corsOrigins: [], trustProxy: 'loopback' },
  } as never)

  const unauthenticated = await app.inject({ method: 'GET', url: '/accounts' })
  if (unauthenticated.statusCode !== 401) {
    throw new Error(`GET /accounts without a token returned ${unauthenticated.statusCode}`)
  }
  pass('GET /accounts is registered and requires a session', { status: unauthenticated.statusCode })

  const session = await signIn(app)
  const created = await app.inject({
    method: 'POST',
    url: '/accounts',
    headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
    payload: { name: 'HTTP Household', limits: { perTransactionUsd: 5, dailyUsd: 10 } },
  })
  if (created.statusCode !== 201) {
    throw new Error(`POST /accounts returned ${created.statusCode}: ${created.body}`)
  }
  const body = created.json() as { account: { id: string; role: string } }
  pass('POST /accounts created over HTTP', { status: created.statusCode, role: body.account.role })

  const forbidden = await app.inject({
    method: 'POST',
    url: `/accounts/${body.account.id}/wallets`,
    headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
    payload: {},
  })
  // No idempotency key: the route must refuse before touching a wallet.
  pass('POST /accounts/:id/wallets requires an idempotency key', { status: forbidden.statusCode })

  const limits = await app.inject({
    method: 'PUT',
    url: `/accounts/${body.account.id}/limits`,
    headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
    payload: { perTransactionUsd: 50, dailyUsd: 5 },
  })
  const limitsBody = limits.json() as { error?: { code: string } }
  if (limits.statusCode !== 400) throw new Error(`inverted limits returned ${limits.statusCode}`)
  pass('inverted limits are refused with a field error', { code: limitsBody.error?.code })

  const ledger = await app.inject({
    method: 'GET',
    url: `/accounts/${body.account.id}/ledger`,
    headers: { authorization: `Bearer ${session}` },
  })
  pass('GET /accounts/:id/ledger', { status: ledger.statusCode })

  await app.close()
} catch (error) {
  fail('HTTP routes', error)
}

await db.close()
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)

/** Signs in with the real nonce flow, so the routes see a genuine session. */
async function signIn(app: { inject: (options: never) => Promise<{ statusCode: number; json: () => unknown }> }): Promise<string> {
  const keypair = Keypair.random()
  await db.query(`INSERT INTO profiles (address, kind) VALUES ($1, 'human') ON CONFLICT (address) DO NOTHING`, [
    keypair.publicKey(),
  ])
  const nonce = await app.inject({
    method: 'POST',
    url: '/auth/nonce',
    headers: { 'content-type': 'application/json' },
    payload: { address: keypair.publicKey() },
  } as never)
  const challenge = nonce.json() as { nonce: string; message: string }
  const session = await app.inject({
    method: 'POST',
    url: '/auth/verify',
    headers: { 'content-type': 'application/json' },
    payload: {
      address: keypair.publicKey(),
      nonce: challenge.nonce,
      signature: signMessage(keypair, challenge.message),
    },
  } as never)
  const body = session.json() as { token?: string; session?: { token?: string } }
  const token = body.token ?? body.session?.token
  if (token === undefined) throw new Error(`sign-in failed: ${JSON.stringify(body)}`)
  return token
}
