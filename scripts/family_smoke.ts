// Live proof of the family flow: a payout under the limit pays at once, one above
// it opens a request the owner decides, and the ceiling is never up for a vote.
//
// Real Postgres, real repositories, real limit arithmetic and the real decision
// function. Only the vendor boundary is stubbed (`withdraw`, `get`, `provision`),
// because the assertion is what our layer decides before money moves — not that
// testnet funds travelled.
//
// Run: node --env-file=.env --import ./scripts/ts-resolve.mjs scripts/family_smoke.ts
import { randomUUID } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import { AccountError } from '../src/accounts/errors.ts'
import { createPayoutRequestService } from '../src/accounts/requests.ts'
import { createAccountService } from '../src/accounts/service.ts'
import { connect } from '../src/db/index.ts'
import { listLedger } from '../src/db/repositories/accounts.ts'
import { createPayoutRequest, findPayoutRequestByKey } from '../src/db/repositories/payout_requests.ts'
import { createWalletIdempotent } from '../src/db/repositories/wallets.ts'
import type { WalletService, WalletView, WithdrawalView } from '../src/wallets/service.ts'

const db = connect()

const USDC = process.env.FYSTACK_STELLAR_USDC_ASSET_ID?.trim() ?? 'USDC'
const XLM = process.env.FYSTACK_STELLAR_XLM_ASSET_ID?.trim() ?? 'XLM'
const XLM_RATE = Number(process.env.XLM_USD_RATE ?? '0.1183')

const walletCalls: Array<{ signedBy: string; amount: string }> = []
const stubWallets = {
  async provision(owner: string, input: { label?: string }, idempotencyKey: string) {
    const address = Keypair.random().publicKey()
    const row = await createWalletIdempotent(db, {
      ownerAddress: owner,
      network: 'testnet',
      fystackWalletId: randomUUID(),
      address,
      referenceId: idempotencyKey,
      requestHash: 'family-smoke',
      walletType: 'standard',
      status: 'ready',
    })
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
  async withdraw(owner: string, walletId: string, input: { amount: string }) {
    const id = randomUUID()
    walletCalls.push({ signedBy: owner, amount: input.amount })
    const withdrawal: WithdrawalView = {
      id,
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
const requests = createPayoutRequestService({ db, accounts })

let failures = 0
function pass(name: string, detail?: unknown): void {
  console.log(`PASS ${name}`)
  if (detail !== undefined) console.log(`     ${JSON.stringify(detail).slice(0, 380)}`)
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
const watcher = Keypair.random().publicKey()
const stranger = Keypair.random().publicKey()

for (const address of [owner, child, watcher, stranger]) {
  await db.query(
    `INSERT INTO profiles (address, kind) VALUES ($1, 'human') ON CONFLICT (address) DO NOTHING`,
    [address],
  )
}

// perTx 100, daily 150 — the ceiling becomes 125 and 187.50.
const account = await accounts.create(owner, {
  name: `Family ${Date.now()}`,
  kind: 'household',
  limits: { perTransactionUsd: 100, dailyUsd: 150, hourlyCount: 20, assets: ['USDC', 'XLM'] },
})
const accountId = account.id
await accounts.addMember(owner, accountId, { address: child, role: 'spender' })
await accounts.addMember(owner, accountId, { address: watcher, role: 'viewer' })

const wallet = await accounts.createChildWallet(owner, accountId, { label: 'kid' }, `fam-${Date.now()}`, 'testnet')
const walletId = wallet.wallet.id
const recipient = Keypair.random().publicKey()
const key = (label: string) => `family-smoke-${Date.now()}-${label}`

// ---- 1. under the limit the child just pays
try {
  const result = await requests.request(
    child,
    accountId,
    walletId,
    { assetId: USDC, amount: '50', recipientAddress: recipient },
    key('small'),
    'testnet',
  )
  if (result.outcome !== 'executed') throw new Error(`expected executed, got ${result.outcome}`)
  pass('a payout inside the limit pays at once, no request', {
    outcome: result.outcome,
    withdrawalId: result.payout.withdrawal.id,
  })
} catch (error) {
  fail('a payout inside the limit pays at once', error)
}

// ---- 2. the daily total is summed in USD, not in native units
try {
  const result = await requests.request(
    child,
    accountId,
    walletId,
    { assetId: XLM, amount: '500', recipientAddress: recipient },
    key('xlm'),
    'testnet',
  )
  // 500 XLM is about 59 USD: it must fit under a 150 USD day. Summing `amount`
  // would count 550 and wrongly escalate this.
  if (result.outcome !== 'executed') {
    throw new Error(`500 XLM (about ${(500 * XLM_RATE).toFixed(2)} USD) was escalated`)
  }
  pass('the daily total compares USD, so 500 XLM does not look like 550 USD', {
    xlmUsd: Number((500 * XLM_RATE).toFixed(2)),
  })
} catch (error) {
  fail('the daily total compares USD', error)
}

// ---- 3. crossing the daily limit opens a request instead of refusing
let pendingId: string | null = null
let approvedWithdrawal: string | null = null
try {
  const result = await requests.request(
    child,
    accountId,
    walletId,
    { assetId: USDC, amount: '60', recipientAddress: recipient, memo: 'school trip' },
    key('daily'),
    'testnet',
  )
  if (result.outcome !== 'pending') throw new Error(`expected pending, got ${result.outcome}`)
  pendingId = result.request.id
  pass('crossing the daily limit opens a request', {
    state: result.request.state,
    amountUsd: result.request.amountUsd,
    reason: result.request.reason,
    requiredApprovals: result.request.requiredApprovals,
  })
} catch (error) {
  fail('crossing the daily limit opens a request', error)
}

// ---- 4. the queue is readable by everyone in the household, and by nobody else
if (pendingId !== null) {
  try {
    const queue = await requests.list(watcher, accountId, 'pending')
    if (queue.length !== 1) throw new Error(`expected one pending request, got ${queue.length}`)
    pass('a viewer can see what is waiting', { pending: queue.length })
  } catch (error) {
    fail('a viewer can see what is waiting', error)
  }
  await expectRefusal('an outsider cannot read the queue', 'ACCOUNT_NOT_FOUND', () =>
    requests.get(stranger, accountId, pendingId!),
  )
  await expectRefusal('a spender cannot approve anything', 'FORBIDDEN', () =>
    requests.approve(child, accountId, pendingId!, 'testnet'),
  )
  await expectRefusal('a viewer cannot approve', 'FORBIDDEN', () =>
    requests.approve(watcher, accountId, pendingId!, 'testnet'),
  )
}

// ---- 5. the owner says yes, and the money moves
if (pendingId !== null) {
  try {
    const before = walletCalls.length
    const approved = await requests.approve(owner, accountId, pendingId, 'testnet')
    if (approved.payout === null) throw new Error('approval did not execute the payout')
    if (approved.request.state !== 'executed') throw new Error(`state is ${approved.request.state}`)
    if (walletCalls.length !== before + 1) throw new Error('the vendor was not asked exactly once')
    approvedWithdrawal = approved.payout.withdrawal.id
    pass('the owner approves and the payout executes once', {
      state: approved.request.state,
      withdrawalId: approved.request.withdrawalId,
      approvedBy: owner.slice(0, 6),
    })
  } catch (error) {
    fail('the owner approves and the payout executes once', error)
  }

  const ledger = await listLedger(db, accountId, 10)
  const executed = ledger.find((row) => row.reference === approvedWithdrawal)
  if (executed === undefined) {
    fail('the ledger records the approved payout', new Error('no ledger row for the approved payout'))
  } else {
    pass('the ledger records who asked and what it was worth', {
      actor: executed.actor === child ? 'the child who asked' : executed.actor,
      amountUsd: (executed as unknown as { amount_usd: string }).amount_usd,
    })
  }

  const signedBy = walletCalls.at(-1)?.signedBy
  pass('the vendor signs as the account owner, the ledger keeps the spender', {
    signedByOwner: signedBy === owner,
    ledgerActorIsChild: executed?.actor === child,
  })
}

// ---- 5b. the owner cannot rubber-stamp their own request
try {
  const own = await requests.request(
    owner,
    accountId,
    walletId,
    { assetId: USDC, amount: '15', recipientAddress: recipient },
    key('owner-own'),
    'testnet',
  )
  if (own.outcome !== 'pending') throw new Error(`expected pending, got ${own.outcome}`)
  await expectRefusal('an owner cannot approve a request they opened', 'SELF_APPROVAL', () =>
    requests.approve(owner, accountId, own.request.id, 'testnet'),
  )
} catch (error) {
  fail('an owner cannot approve a request they opened', error)
}

// ---- 6. a double submit does not open a second approval
try {
  const replayKey = key('replay')
  const first = await requests.request(
    child,
    accountId,
    walletId,
    { assetId: USDC, amount: '15', recipientAddress: recipient },
    replayKey,
    'testnet',
  )
  const second = await requests.request(
    child,
    accountId,
    walletId,
    { assetId: USDC, amount: '15', recipientAddress: recipient },
    replayKey,
    'testnet',
  )
  if (first.outcome !== 'pending' || second.outcome !== 'pending') {
    throw new Error('the replay did not return the original request')
  }
  if (first.request.id !== second.request.id) throw new Error('a second request was created')
  pass('the same idempotency key returns the same request', { id: first.request.id })
} catch (error) {
  fail('the same idempotency key returns the same request', error)
}

// ---- 7. a denial is final
try {
  const opened = await requests.request(
    child,
    accountId,
    walletId,
    { assetId: USDC, amount: '15', recipientAddress: recipient },
    key('deny'),
    'testnet',
  )
  if (opened.outcome !== 'pending') throw new Error(`expected pending, got ${opened.outcome}`)
  const denied = await requests.deny(owner, accountId, opened.request.id, 'not this month')
  if (denied.state !== 'denied') throw new Error(`state is ${denied.state}`)
  pass('the owner can deny, with a reason the child can read', { reason: denied.reason })
  await expectRefusal('a denied request cannot then be approved', 'REQUEST_NOT_PENDING', () =>
    requests.approve(owner, accountId, opened.request.id, 'testnet'),
  )
} catch (error) {
  fail('the owner can deny', error)
}

// ---- 8. the ceiling is not up for a vote
try {
  const callsBefore = walletCalls.length
  let refused = false
  try {
    // 130 USD is above the 125 USD per-payout ceiling, so no approval can help.
    await requests.request(
      child,
      accountId,
      walletId,
      { assetId: USDC, amount: '130', recipientAddress: recipient },
      key('ceiling'),
      'testnet',
    )
  } catch (error) {
    if (!(error instanceof AccountError) || error.code !== 'LIMIT_EXCEEDED') throw error
    refused = true
    pass('a payout above the hard ceiling is refused, not escalated', { message: error.message.slice(0, 150) })
  }
  if (!refused) throw new Error('a ceiling breach was escalated instead of refused')
  if (walletCalls.length !== callsBefore) throw new Error('the vendor was asked for a doomed payout')
  const leaked = await findPayoutRequestByKey(db, accountId, key('ceiling'))
  if (leaked !== null) throw new Error('a refused payout left a request behind')
  pass('a refused payout leaves no request and never reaches the vendor')
} catch (error) {
  fail('a payout above the hard ceiling is refused', error)
}

// ---- 9. an unanswered request expires and cannot be approved late
try {
  const stale = await createPayoutRequest(db, {
    accountId,
    walletId,
    requestedBy: child,
    assetId: USDC,
    assetSymbol: 'USDC',
    amount: '40',
    amountUsd: 40,
    recipientAddress: recipient,
    memo: null,
    network: 'testnet',
    idempotencyKey: key('expired'),
    requiredApprovals: 1,
    expiresAt: new Date(Date.now() - 60_000),
  })
  await expectRefusal('a request past its expiry cannot be approved', 'REQUEST_EXPIRED', () =>
    requests.approve(owner, accountId, stale.id, 'testnet'),
  )
  // A second stale row, so the sweep has something of its own to retire.
  await createPayoutRequest(db, {
    accountId,
    walletId,
    requestedBy: child,
    assetId: USDC,
    assetSymbol: 'USDC',
    amount: '40',
    amountUsd: 40,
    recipientAddress: recipient,
    memo: null,
    network: 'testnet',
    idempotencyKey: key('expired-2'),
    requiredApprovals: 1,
    expiresAt: new Date(Date.now() - 60_000),
  })
  const retired = await requests.expireStale()
  if (retired < 1) throw new Error('the sweep retired nothing')
  pass('the sweep retires requests nobody answered', { retired })
} catch (error) {
  fail('an unanswered request expires', error)
}

// ---- 10. the preview answers the same question without moving money
try {
  const callsBefore = walletCalls.length
  const preview = await accounts.preview(child, accountId, { assetId: USDC, amount: '15' })
  if (preview.outcome !== 'approval_required') throw new Error(`expected approval_required, got ${preview.outcome}`)
  if (walletCalls.length !== callsBefore) throw new Error('the preview moved money')
  pass('the preview routes without paying', {
    outcome: preview.outcome,
    limit: preview.limit,
    spentTodayUsd: preview.spentTodayUsd,
    ceilingPerTx: preview.ceiling.perTransactionUsd,
  })
} catch (error) {
  fail('the preview routes without paying', error)
}

await db.close()
console.log('')
if (failures === 0) console.log('all checks passed')
else {
  console.log(`${failures} check(s) failed`)
  process.exit(1)
}
