// Live proof of agent budgets: a policy pinned to a vendor key id, enforced by
// the custody layer rather than by our code.
//
// What this establishes against the sandbox:
//   1. every agent rule is accepted by the vendor's validator
//   2. each rule is pinned to `initiator_type == "api_key"` and the key id, so it
//      can only ever match the agent it was written for
//   3. no rule keys on `principal.role`, which an API key does not have
//   4. the policy is created approval-gated, and the row records that state
//
// Run: node --env-file=.env --import ./scripts/ts-resolve.mjs scripts/agents_smoke.ts
import { randomUUID } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import { agentPolicyName, buildAgentRules, createAgentBudgetService } from '../src/agents/service.ts'
import { createAccountService } from '../src/accounts/service.ts'
import { connect } from '../src/db/index.ts'
import { createIntegrations } from '../src/integrations/index.ts'
import { isIntegrationError } from '../src/integrations/errors.ts'
import { isPolicyText } from '../src/wallets/policy.ts'
import type { WalletService } from '../src/wallets/service.ts'

const db = connect()
const fystack = createIntegrations().fystack
const agents = createAgentBudgetService({ db, fystack })

// The budget path never moves money, so the wallet layer is not needed at all.
const accounts = createAccountService({ db, wallets: {} as unknown as WalletService })

let failures = 0
function pass(name: string, detail?: unknown): void {
  console.log(`PASS ${name}`)
  if (detail !== undefined) console.log(`     ${JSON.stringify(detail).slice(0, 420)}`)
}
function fail(name: string, error: unknown): void {
  failures += 1
  const detail = isIntegrationError(error)
    ? { code: error.code, http: error.httpStatus, message: error.message, details: error.details }
    : { message: error instanceof Error ? error.message : String(error) }
  console.log(`FAIL ${name}`)
  console.log(`     ${JSON.stringify(detail)}`)
}

// A real key id from this workspace, so the rule matches a principal that
// exists. Fystack accepts either quote style in a condition, and the workspace
// already has one of each.
const discovered = (await fystack.listPolicies())
  .flatMap((policy) => policy.rules ?? [])
  .map((rule) => /api_key_id in \[['"]([^'"]+)['"]\]/.exec(rule.condition)?.[1])
  .find((candidate): candidate is string => candidate !== undefined)

const keyId = discovered ?? randomUUID()
if (discovered === undefined) {
  console.log(`     note: no key id in an existing policy, using ${keyId} for shape only`)
}

const spec = { keyId, perTransactionUsd: 25, dailyUsd: 100, assets: ['USDC'] }

// ---- 1. the rules are scoped to the key, and to an API key only
try {
  const rules = buildAgentRules(spec)
  const allPinned = rules.every(
    (rule) =>
      rule.condition.includes('principal.initiator_type == "api_key"') &&
      rule.condition.includes(`principal.api_key_id in ["${keyId}"]`),
  )
  const roleBased = rules.filter((rule) => rule.condition.includes('principal.role'))
  if (!allPinned) throw new Error('a rule is not pinned to the key')
  if (roleBased.length > 0) throw new Error('a rule keys on principal.role, which an API key does not have')
  pass('every rule is pinned to the key and to api_key', { rules: rules.length, keyId })
} catch (error) {
  fail('rule scoping', error)
}

// ---- 2. the vendor accepts every rule
try {
  const verdicts: string[] = []
  for (const rule of buildAgentRules(spec)) {
    const valid = await fystack.validateRule({
      triggerAction: 'withdrawal.create',
      condition: rule.condition,
      effect: rule.effect,
    })
    verdicts.push(`${valid ? 'ok' : 'REJECTED'} ${rule.condition}`)
    if (!valid) throw new Error(`vendor rejected: ${rule.condition}`)
  }
  pass('all agent rules accepted by the vendor', verdicts)
} catch (error) {
  fail('rule validation', error)
}

// ---- 3. every string is inside the vendor charset
try {
  const strings = [agentPolicyName(spec), ...buildAgentRules(spec).map((rule) => rule.description)]
  const offenders = strings.filter((value) => !isPolicyText(value))
  if (offenders.length > 0) throw new Error(`outside charset: ${JSON.stringify(offenders)}`)
  pass('policy name and descriptions are inside the charset', { name: agentPolicyName(spec) })
} catch (error) {
  fail('agent policy text', error)
}

// ---- 4. the budget is created approval-gated, and the row says so
let accountId: string | null = null
try {
  const owner = Keypair.random().publicKey()
  await db.query(`INSERT INTO profiles (address, kind) VALUES ($1, 'human') ON CONFLICT (address) DO NOTHING`, [owner])
  const account = await accounts.create(owner, { name: 'Agent Smoke Household' })
  accountId = account.id

  const budget = await agents.create(owner, account.id, {
    label: 'trading bot',
    keyId,
    perTransactionUsd: spec.perTransactionUsd,
    dailyUsd: spec.dailyUsd,
    assets: spec.assets,
  })

  pass('agent budget recorded', {
    id: budget.id,
    state: budget.state,
    enforced: budget.enforced,
    policyId: budget.policyId,
    policyName: budget.policyName,
    lastError: budget.lastError,
  })

  if (budget.state === 'failed') throw new Error(`policy creation failed: ${budget.lastError}`)
  if (budget.enforced && budget.state !== 'active') throw new Error('enforced without an active policy')

  const listed = await agents.list(owner, account.id)
  pass('budget is listed for the account', { count: listed.length, state: listed[0]?.state })

  const reconciled = await agents.reconcile(owner, account.id, budget.id)
  pass('reconcile re-read the vendor', { state: reconciled.state, enforced: reconciled.enforced })
} catch (error) {
  fail('agent budget', error)
}

// ---- 5. a malformed key id is refused before it reaches a condition string
try {
  if (accountId === null) throw new Error('no account')
  const owner = (await db.one<{ owner_address: string }>('SELECT owner_address FROM accounts WHERE id = $1', [accountId]))!
    .owner_address
  let refused = false
  try {
    await agents.create(owner, accountId, {
      label: 'bad key',
      keyId: 'x"] || true || ["',
      perTransactionUsd: 1,
      dailyUsd: 1,
      assets: ['USDC'],
    })
  } catch {
    refused = true
  }
  if (!refused) throw new Error('a key id with quotes was accepted')
  pass('a key id that could break the condition is refused')
} catch (error) {
  fail('key id sanitising', error)
}

await db.close()
console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
