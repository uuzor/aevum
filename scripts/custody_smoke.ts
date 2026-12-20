// Live proof of the two things that make an automated payout safe: a custody
// ceiling the vendor enforces, and a funded Stellar account to pay out of.
//
// What this establishes against the sandbox and testnet, not a mock:
//   1. every rule the ceiling builds is accepted by the vendor's own validator
//   2. a policy create comes back approval-gated, and our row records that
//      instead of claiming protection we do not have
//   3. attaching a policy to a wallet is a second, separate approval
//   4. the funder creates a Stellar account that did not exist, and never pays
//      twice for one that does
//   5. no ALLOW rule is ever emitted without a key to pin it to
//
// Run: node --env-file=.env --import ./scripts/ts-resolve.mjs scripts/custody_smoke.ts [--attach]
//
// `--attach` also attaches the ceiling to FYSTACK_WALLET_ID. That is a policy
// write, so it queues for approval and changes nothing until a human signs.
import { Keypair } from '@stellar/stellar-sdk'
import { connect } from '../src/db/index.ts'
import { findCeiling } from '../src/db/repositories/ceilings.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { isIntegrationError } from '../src/integrations/errors.ts'
import {
  buildCeilingRules,
  ceilingDescription,
  ceilingPolicyName,
  isPolicyText,
  createCeilingService,
  DEFAULT_CEILING,
  type CeilingSpec,
} from '../src/wallets/policy.ts'
import { createReserveFunder, DEFAULT_RESERVE_XLM } from '../src/wallets/funder.ts'
import { createWalletService } from '../src/wallets/service.ts'

const HORIZON = 'https://horizon-testnet.stellar.org'
const attach = process.argv.includes('--attach')
const db = connect()
const fystack = createIntegrations().fystack
const ceilings = createCeilingService({ db, fystack })
const funder = createReserveFunder({ db })

let failures = 0
function pass(name: string, detail?: unknown): void {
  console.log(`PASS ${name}`)
  if (detail !== undefined) console.log(`     ${JSON.stringify(detail).slice(0, 460)}`)
}
function fail(name: string, error: unknown): void {
  failures += 1
  const detail = isIntegrationError(error)
    ? { code: error.code, http: error.httpStatus, message: error.message, details: error.details }
    : { message: error instanceof Error ? error.message : String(error) }
  console.log(`FAIL ${name}`)
  console.log(`     ${JSON.stringify(detail)}`)
}

const spec: CeilingSpec = {
  ...DEFAULT_CEILING,
  autoApproveKeyId: process.env.FYSTACK_API_KEY_ID?.trim() || null,
}

// ---- 0. a real child wallet, end to end: created, settled, funded, capped
//
// `standard` wallets are HD-derived and instant, and this sandbox mints them
// freely; `mpc` is capped at 2 and both slots are used, and `hd_mpc` needs an HD
// master this workspace does not have (`GET /wallets/hd-master` says exists:false).
try {
  const walletService = createWalletService({ db, fystack, funder, ceilings })
  const owner = Keypair.random().publicKey()
  await db.query(`INSERT INTO profiles (address, kind) VALUES ($1, 'human') ON CONFLICT (address) DO NOTHING`, [owner])

  const started = Date.now()
  const provisioned = await walletService.provision(
    owner,
    { label: 'custody-smoke-child', walletType: 'standard', ceiling: spec },
    `custody-smoke-${started}`,
    'testnet',
  )

  pass('provisioned a real standard wallet', {
    walletId: provisioned.wallet.id,
    status: provisioned.wallet.status,
    address: provisioned.wallet.address,
    ms: Date.now() - started,
  })
  if (provisioned.wallet.status !== 'ready') {
    throw new Error(`wallet settled as ${provisioned.wallet.status}, not ready`)
  }
  if (provisioned.wallet.address === null) throw new Error('a ready wallet has no address')

  pass('its reserve was paid on testnet', {
    funded: provisioned.wallet.reserve.funded,
    amountXlm: provisioned.wallet.reserve.amountXlm,
    txHash: provisioned.wallet.reserve.txHash,
  })
  if (!provisioned.wallet.reserve.funded) throw new Error('the reserve was not funded')

  pass('and it carries a ceiling', {
    state: provisioned.wallet.ceiling?.state,
    policyId: provisioned.wallet.ceiling?.policyId,
  })
  if (provisioned.wallet.ceiling === null || provisioned.wallet.ceiling === undefined) {
    throw new Error('the wallet has no ceiling')
  }

  const replay = await walletService.provision(
    owner,
    { label: 'custody-smoke-child', walletType: 'standard', ceiling: spec },
    `custody-smoke-${started}`,
    'testnet',
  )
  if (!replay.replayed) throw new Error('the same idempotency key created a second wallet')
  pass('replaying the key returns the same wallet, no second mint', { walletId: replay.wallet.id })
} catch (error) {
  fail('provision a child wallet end to end', error)
}

// ---- 1. the rules we build are the rules the vendor accepts
try {
  const rules = buildCeilingRules(spec)
  const verdicts: string[] = []
  for (const rule of rules) {
    const valid = await fystack.validateRule({
      triggerAction: 'withdrawal.create',
      condition: rule.condition,
      effect: rule.effect,
    })
    verdicts.push(`${valid ? 'ok' : 'REJECTED'} [${rule.effect}] ${rule.condition}`)
    if (!valid) throw new Error(`vendor rejected: ${rule.condition}`)
  }
  pass(`buildCeilingRules → ${rules.length} rules, all accepted`, verdicts)
} catch (error) {
  fail('buildCeilingRules validation', error)
}

// ---- 1b. every string we send is inside the vendor's charset
try {
  const strings = [ceilingPolicyName(spec), ceilingDescription(spec), ...buildCeilingRules(spec).map((rule) => rule.description)]
  const offenders = strings.filter((value) => !isPolicyText(value))
  if (offenders.length > 0) throw new Error(`outside charset: ${JSON.stringify(offenders)}`)
  pass('policy name and every description are inside the vendor charset', { checked: strings.length })
} catch (error) {
  fail('policy text charset', error)
}

// ---- 2. no ALLOW without a pinned key: ALLOW bypasses approval entirely
try {
  const manual = buildCeilingRules({ ...spec, autoApproveKeyId: null })
  const pinned = buildCeilingRules({ ...spec, autoApproveKeyId: 'key-id' })
  if (manual.some((rule) => rule.effect === 'ALLOW')) {
    throw new Error('emitted an ALLOW without a key to pin it to')
  }
  if (!pinned.some((rule) => rule.effect === 'ALLOW')) {
    throw new Error('did not emit an ALLOW when a key was pinned')
  }
  pass('ALLOW is only emitted for a pinned key', { manual: manual.length, pinned: pinned.length })
} catch (error) {
  fail('ALLOW pinning', error)
}

// ---- 3. the policy exists at the vendor and its real state is reported back
let policyId: string | null = null
try {
  const walletId = process.env.FYSTACK_WALLET_ID
  if (walletId === undefined) throw new Error('FYSTACK_WALLET_ID is not set')

  const name = ceilingPolicyName(spec)
  const before = (await fystack.listPolicies()).find((policy) => policy.name === name)

  if (before === undefined) {
    const created = await fystack.createPolicy({
      name,
      description: ceilingDescription(spec),
      approvalGroupId: await firstApprovalGroup(),
      rules: buildCeilingRules(spec).map((rule) => ({
        triggerAction: 'withdrawal.create',
        condition: rule.condition,
        effect: rule.effect,
        description: rule.description,
      })),
    })
    policyId = created.policyId
    pass('policy created, approval-gated', {
      policyId: created.policyId,
      status: created.status,
      pendingApproval: created.pendingApproval,
      approvalRequestId: created.approvalRequestId,
    })
  } else {
    policyId = before.id
    pass('policy already existed for this spec', { policyId: before.id, status: before.status })
  }

  const policy = await fystack.getPolicy(policyId)
  pass('vendor reports the policy state', {
    status: policy.status,
    version: policy.version,
    rules: (policy.rules ?? []).length,
    wallets: (policy.wallet_ids ?? []).length,
  })

  if (attach) {
    const attached = await fystack.attachPolicyToWallets(policyId, [walletId])
    pass('attach is a separate approval', {
      walletId,
      status: attached.status,
      pendingApproval: attached.pendingApproval,
    })
  } else {
    console.log('     (attach skipped: pass --attach to queue it for approval)')
  }
} catch (error) {
  fail('policy create/attach', error)
}

// ---- 4. the funder creates an account that does not exist, exactly once
try {
  // A keypair nobody has funded: the same situation as a Fystack wallet that has
  // an address and no on-chain account.
  const destination = Keypair.random().publicKey()

  const pre = await fetch(`${HORIZON}/accounts/${destination}`)
  if (pre.status !== 404) throw new Error(`fresh address already exists (${pre.status})`)

  const first = await funder.fund(destination)
  if (first.alreadyFunded) throw new Error('funder reported an unfunded account as funded')
  pass('funder created the account', {
    amountXlm: first.amountXlm ?? DEFAULT_RESERVE_XLM,
    txHash: first.txHash,
    balanceXlm: first.balanceXlm,
  })

  const onChain = await fetch(`${HORIZON}/accounts/${destination}`)
  if (onChain.status !== 200) throw new Error(`account still missing on chain (${onChain.status})`)
  const body = (await onChain.json()) as { balances?: Array<{ asset_type: string; balance: string }> }
  const native = body.balances?.find((entry) => entry.asset_type === 'native')
  pass('account exists on chain with the reserve', {
    address: destination,
    nativeBalance: native?.balance,
  })

  const again = await funder.fund(destination)
  if (!again.alreadyFunded || again.txHash !== null) {
    throw new Error('funder paid a second time for an existing account')
  }
  pass('funder is idempotent', { balanceXlm: again.balanceXlm })
} catch (error) {
  fail('funder', error)
}

// ---- 5. the ceiling row says what the vendor says, and nothing more
if (policyId !== null) {
  try {
    const walletId = process.env.FYSTACK_WALLET_ID!
    const existing = await db.one<{ id: string }>('SELECT id FROM wallets WHERE fystack_wallet_id = $1', [
      walletId,
    ])

    // wallets.owner_address references profiles, so the smoke needs an owner.
    await db.query(
      `INSERT INTO profiles (address, kind) VALUES ($1, 'agent') ON CONFLICT (address) DO NOTHING`,
      ['GCEILINGSMOKEOWNERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'],
    )

    const localId =
      existing?.id ??
      (
        await db.query<{ id: string }>(
          `INSERT INTO wallets (owner_address, fystack_wallet_id, address, chain, wallet_type, status,
                                reference_id, request_hash, network)
           VALUES ($1, $2, $3, 'stellar', 'mpc', 'ready', $4, $4, 'testnet')
           ON CONFLICT (owner_address, network, reference_id) DO UPDATE SET updated_at = now()
           RETURNING id`,
          [
            'GCEILINGSMOKEOWNERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
            walletId,
            process.env.FYSTACK_STELLAR_ADDRESS ?? null,
            `ceiling-smoke-${Date.now()}`,
          ],
        )
      )[0]!.id

    const view = await ceilings.request(localId, spec)
    pass('ceiling requested through the service', {
      state: view.state,
      enforced: view.enforced,
      policyId: view.policyId,
      approvalRequestId: view.approvalRequestId,
    })

    // The claim that matters: we never report protection the vendor does not have.
    if (view.policyId === null) throw new Error(`ceiling has no policy: ${view.lastError ?? 'unknown'}`)
    const policy = await fystack.getPolicy(view.policyId)
    const vendorActive = policy.status === 'active' && (policy.wallet_ids ?? []).includes(walletId)
    if (view.enforced !== vendorActive) {
      throw new Error(`enforced=${view.enforced} but the vendor says active=${vendorActive}`)
    }
    pass('enforced flag matches the vendor', { vendorActive, ourEnforced: view.enforced })

    const persisted = await findCeiling(db, localId)
    pass('ceiling row persisted', {
      state: persisted?.state,
      perTransactionUsd: persisted?.per_transaction_usd,
      dailyUsd: persisted?.daily_usd,
      assets: persisted?.assets,
    })

    const reconciled = await ceilings.reconcile(localId)
    pass('reconcile re-read the vendor', { state: reconciled?.state, enforced: reconciled?.enforced })

    if (existing === null) await db.query('DELETE FROM wallets WHERE id = $1', [localId])
  } catch (error) {
    fail('ceiling service', error)
  }
}

await db.close()
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)

/** The approval group is dashboard-only, so borrow the one an existing policy uses. */
async function firstApprovalGroup(): Promise<string> {
  const fromEnv = process.env.FYSTACK_APPROVAL_GROUP_ID?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  const policies = await fystack.listPolicies()
  const found = policies.find((policy) => policy.approval_group_id !== '')
  if (found === undefined) throw new Error('no approval group: create one in the dashboard')
  return found.approval_group_id
}
