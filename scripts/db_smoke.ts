// End-to-end check of the database layer against the real Neon instance.
// Creates one throwaway profile and deletes it again (CASCADE cleans the rest).
// Run: node --env-file=.env scripts/db_smoke.ts
import { randomUUID } from 'node:crypto'
import { Keypair } from '@stellar/stellar-sdk'
import {
  IdempotencyConflictError,
  connect,
  consumeNonce,
  createNonce,
  createRampOrderIdempotent,
  createSession,
  createWalletIdempotent,
  deleteWalletById,
  listWalletsForOwner,
  createWithdrawalIdempotent,
  findLiveSession,
  findRampOrderForOwner,
  findRampUserForOwner,
  findWalletForOwner,
  hashRequest,
  isCheckViolation,
  isUniqueViolation,
  listInflightWithdrawals,
  listRampOrdersForOwner,
  markProviderEventProcessed,
  recordProviderEvent,
  revokeSession,
  updateProfile,
  updateRampOrderStatus,
  updateRampUserKyc,
  updateWithdrawalFromProvider,
  upsertProfile,
  upsertRampUser,
  type Database,
} from '../src/db/index.ts'

const runId = randomUUID().slice(0, 8)
const address = `SMOKE_${runId}`
/** Extra profiles a check creates, so cleanup leaves nothing behind. */
const borrowed: string[] = []
const walletAddress = `GSMOKE${runId}`

let failures = 0

function pass(name: string, detail?: unknown): void {
  console.log(`PASS ${name}`)
  if (detail !== undefined) console.log(`     ${JSON.stringify(detail).slice(0, 260)}`)
}

function fail(name: string, error: unknown): void {
  failures += 1
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  console.log(`FAIL ${name}\n     ${message}`)
}

async function check(name: string, fn: () => unknown): Promise<void> {
  try {
    pass(name, await fn())
  } catch (error) {
    fail(name, error)
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

/** Strips NUMERIC's scale padding: "0.968804500000000000" -> "0.9688045". */
function trimScale(value: string): string {
  return value.includes('.') ? value.replace(/0+$/, '').replace(/\.$/, '') : value
}

async function expectFailure(
  name: string,
  fn: () => Promise<unknown>,
  predicate: (error: unknown) => boolean,
): Promise<void> {
  try {
    await fn()
    fail(name, new Error('expected the database to reject this, but it was accepted'))
  } catch (error) {
    if (predicate(error)) pass(name)
    else fail(name, error)
  }
}

async function cleanup(db: Database): Promise<void> {
  await db.query('DELETE FROM sessions WHERE address = $1', [address])
  await db.query('DELETE FROM auth_nonces WHERE address = $1', [address])
  await db.query('DELETE FROM provider_events WHERE event_id LIKE $1', [`smoke-${runId}%`])
  await db.query('DELETE FROM profiles WHERE address = $1', [address])
  for (const other of borrowed) {
    await db.query('DELETE FROM profiles WHERE address = $1', [other])
  }
}

const db = connect()

try {
  await check('schema has every table', async () => {
    const expected = [
      'auth_nonces',
      'profiles',
      'provider_events',
      'ramp_orders',
      'ramp_users',
      'schema_migrations',
      'sessions',
      'wallets',
      'withdrawals',
    ]
    const rows = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    )
    const found = rows.map((row) => row.table_name)
    const missing = expected.filter((name) => !found.includes(name))
    assert(missing.length === 0, `missing tables: ${missing.join(', ')}`)
    return { tables: found.length }
  })

  const profile = await upsertProfile(db, address)
  const replayProfile = await upsertProfile(db, address)

  await check('profiles upsert is repeatable', () => {
    assert(replayProfile.address === profile.address, 'address changed on upsert')
    return { address: profile.address, kind: profile.kind }
  })

  await check('updated_at trigger fires on update', async () => {
    const before = await upsertProfile(db, address)
    await new Promise((resolve) => setTimeout(resolve, 10))
    const after = await updateProfile(db, address, { username: `smoke_${runId}` })
    assert(after !== null, 'profile disappeared')
    assert(
      after.updated_at.getTime() > before.updated_at.getTime(),
      `updated_at did not advance (${before.updated_at.toISOString()} -> ${after.updated_at.toISOString()})`,
    )
    return { username: after.username, updatedAt: after.updated_at.toISOString() }
  })

  const walletRequest = {
    ownerAddress: address,
    network: 'testnet' as const,
    fystackWalletId: randomUUID(),
    address: walletAddress,
    label: 'treasury',
  }
  const walletHash = hashRequest(walletRequest)
  const wallet = await createWalletIdempotent(db, {
    ...walletRequest,
    referenceId: `prov-${runId}`,
    requestHash: walletHash,
    status: 'ready',
  })

  await check('wallet creation replays on the same key and body', async () => {
    const again = await createWalletIdempotent(db, {
      ...walletRequest,
      referenceId: `prov-${runId}`,
      requestHash: walletHash,
      status: 'ready',
    })
    assert(again.replayed, 'second call was not reported as a replay')
    assert(again.record.id === wallet.record.id, 'replay produced a different wallet')
    return { walletId: again.record.id, replayed: again.replayed }
  })

  await expectFailure(
    'same key with a different body is rejected',
    () =>
      createWalletIdempotent(db, {
        ...walletRequest,
        label: 'someone-elses-label',
        referenceId: `prov-${runId}`,
        requestHash: hashRequest({ ...walletRequest, label: 'someone-elses-label' }),
      }),
    (error) => error instanceof IdempotencyConflictError,
  )

  await check('a wallet is scoped to its network', async () => {
    const mainnet = await createWalletIdempotent(db, {
      ...walletRequest,
      network: 'mainnet',
      // Provider ids stay globally unique: one provider wallet cannot serve two chains.
      fystackWalletId: randomUUID(),
      referenceId: `prov-${runId}`,
      requestHash: walletHash,
      status: 'ready',
    })
    assert(!mainnet.replayed, 'the same reference id on another network replayed the testnet row')
    assert(mainnet.record.id !== wallet.record.id, 'both networks produced one wallet')
    const testnetOnly = await listWalletsForOwner(db, address, 'testnet')
    assert(
      testnetOnly.every((row) => row.id !== mainnet.record.id),
      "a mainnet wallet leaked into the testnet list",
    )
    const mainnetOnly = await listWalletsForOwner(db, address, 'mainnet')
    assert(
      mainnetOnly.some((row) => row.id === mainnet.record.id),
      'the mainnet wallet is missing from its own network',
    )
    await deleteWalletById(db, mainnet.record.id)
    return { testnet: testnetOnly.length, mainnet: mainnetOnly.length }
  })

  await check('wallet is scoped to its owner', async () => {
    const own = await findWalletForOwner(db, wallet.record.id, address, 'testnet')
    const foreign = await findWalletForOwner(db, wallet.record.id, 'SOMEONE_ELSE', 'testnet')
    assert(own !== null, 'owner cannot read their own wallet')
    assert(foreign === null, 'wallet leaked across owners')
    return { own: own.id, foreign: foreign === null ? 'not found' : 'LEAKED' }
  })

  const withdrawalRequest = {
    ownerAddress: address,
    network: 'testnet' as const,
    walletId: wallet.record.id,
    fystackId: `w-${runId}`,
    amount: '0.9688045',
    assetId: 'e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a5b',
    assetSymbol: 'USDC',
    recipientAddress: 'GCE3JK7N6WXBDEHGL3NCNPWAW7CWKFTZRIBQG4BFPHXAS6WIST2PWRUD',
  }
  const withdrawal = await createWithdrawalIdempotent(db, {
    ...withdrawalRequest,
    status: 'PENDING_APPROVAL',
    autoApproved: true,
    policyBypassed: true,
    referenceId: `wd-${runId}`,
    requestHash: hashRequest(withdrawalRequest),
  })

  await check('policy bypass flags and decimal amount survive the round trip', () => {
    assert(withdrawal.record.policy_bypassed, 'policy_bypassed was lost')
    // NUMERIC(38,18) normalises scale, so the stored string is padded to 18
    // decimals. The value is unchanged; only a string comparison would differ.
    assert(
      trimScale(withdrawal.record.amount) === '0.9688045',
      `amount drifted: ${withdrawal.record.amount}`,
    )
    return {
      stored: withdrawal.record.amount,
      policyBypassed: withdrawal.record.policy_bypassed,
      status: withdrawal.record.status,
    }
  })

  await check('reconciler keeps tx_hash when a later poll has none', async () => {
    await updateWithdrawalFromProvider(db, { fystackId: `w-${runId}`, status: 'EXECUTED' })
    const withHash = await updateWithdrawalFromProvider(db, {
      fystackId: `w-${runId}`,
      status: 'SUCCESS',
      txHash: 'd229869a4b6c1f0e',
    })
    const withoutHash = await updateWithdrawalFromProvider(db, { fystackId: `w-${runId}`, status: 'SUCCESS' })
    assert(withHash?.tx_hash === 'd229869a4b6c1f0e', 'tx_hash was not stored')
    assert(withoutHash?.tx_hash === 'd229869a4b6c1f0e', 'tx_hash was wiped by a hashless update')
    assert(withoutHash?.status === 'SUCCESS', 'status did not update')
    return { status: withoutHash.status, txHash: withoutHash.tx_hash }
  })

  await check('large NUMERIC keeps full precision', async () => {
    const exact = '12345678901234567890.123456789012345678'
    const row = await createWithdrawalIdempotent(db, {
      ...withdrawalRequest,
      fystackId: `w-prec-${runId}`,
      amount: exact,
      referenceId: `wd-prec-${runId}`,
      requestHash: hashRequest({ amount: exact }),
      status: 'PENDING_APPROVAL',
    })
    assert(row.record.amount === exact, `precision lost: ${row.record.amount}`)
    return { stored: row.record.amount }
  })

  await check('inflight query returns only unfinished withdrawals', async () => {
    const inflight = await listInflightWithdrawals(db, 500)
    const ids = inflight.map((row) => row.fystack_id)
    assert(ids.includes(`w-prec-${runId}`), 'pending withdrawal missing from inflight set')
    assert(!ids.includes(`w-${runId}`), 'settled withdrawal leaked into inflight set')
    return { inflight: inflight.length }
  })

  await check('ramp user and order round trip', async () => {
    const rampUser = await upsertRampUser(db, {
      ownerAddress: address,
      network: 'testnet' as const,
      gaianUserId: `gaian-${runId}`,
      kycStatus: 'APPROVED',
    })
    const order = await createRampOrderIdempotent(db, {
      ownerAddress: address,
      network: 'testnet' as const,
      gaianOrderId: `order-${runId}`,
      quoteId: `quote-${runId}`,
      direction: 'on',
      status: 'awaiting_deposit',
      statusLabel: 'awaiting_deposit',
      fiatAmount: '20000',
      fiatCurrency: 'VND',
      settlementAmount: '0.9688045',
      settlementCurrency: 'USDC',
      depositAddress: 'GCE3JK7N6WXBDEHGL3NCNPWAW7CWKFTZRIBQG4BFPHXAS6WIST2PWRUD',
      memo: '0c7b7714502e',
      referenceId: `ro-${runId}`,
      requestHash: hashRequest({ quoteId: `quote-${runId}` }),
    })
    await updateRampOrderStatus(db, { gaianOrderId: `order-${runId}`, status: 'completed', txHash: 'tx-1' })
    const reread = await findRampOrderForOwner(db, order.record.id, address, 'testnet')
    const owner = await findRampUserForOwner(db, address, 'testnet')
    await updateRampUserKyc(db, {
      ownerAddress: address,
      network: 'testnet' as const,
      kycStatus: 'APPROVED',
    })
    assert(reread !== null, 'ramp order not found for its owner')
    assert(owner !== null, 'ramp user not found for its owner')
    assert(reread.status === 'completed', 'ramp order status did not update')
    assert(reread.memo === '0c7b7714502e', 'ramp memo was lost')
    assert(owner.kyc_status === 'APPROVED', 'kyc status wrong')
    return { status: reread.status, memo: reread.memo, fiat: `${reread.fiat_amount} ${reread.fiat_currency}` }
  })

  await check('order listing pages by keyset without repeating or skipping', async () => {
    const other = Keypair.random().publicKey()
    borrowed.push(other)
    await upsertProfile(db, other)
    await upsertRampUser(db, {
      ownerAddress: other,
      network: 'testnet',
      gaianUserId: `gaian-other-${runId}`,
      kycStatus: 'APPROVED',
    })

    const made: string[] = []
    for (const n of [1, 2, 3]) {
      const row = await createRampOrderIdempotent(db, {
        ownerAddress: address,
        network: 'testnet' as const,
        gaianOrderId: `order-page-${n}-${runId}`,
        quoteId: `quote-page-${n}-${runId}`,
        direction: n === 3 ? 'off' : 'on',
        ...(n === 3
          ? {
              payout: {
                country: 'PH',
                bankCode: '010530000',
                accountNumber: '1234567890',
                beneficiaryName: 'A Beneficiary',
              },
            }
          : {}),
        status: 'awaiting_deposit',
        statusLabel: 'awaiting_deposit',
        fiatAmount: '100',
        fiatCurrency: n === 3 ? 'PHP' : 'VND',
        settlementAmount: '1.5',
        settlementCurrency: 'USDC',
        depositAddress: 'GCE3JK7N6WXBDEHGL3NCNPWAW7CWKFTZRIBQG4BFPHXAS6WIST2PWRUD',
        memo: `memo-${n}`,
        referenceId: `ro-page-${n}-${runId}`,
        requestHash: hashRequest({ quoteId: `quote-page-${n}-${runId}` }),
      })
      made.push(row.record.id)
    }

    // A row belonging to someone else must never appear in this owner's feed.
    await createRampOrderIdempotent(db, {
      ownerAddress: other,
      network: 'testnet' as const,
      gaianOrderId: `order-other-${runId}`,
      quoteId: `quote-other-${runId}`,
      direction: 'on',
      status: 'awaiting_deposit',
      fiatAmount: '10',
      fiatCurrency: 'VND',
      settlementAmount: '0.1',
      settlementCurrency: 'USDC',
      depositAddress: 'GCE3JK7N6WXBDEHGL3NCNPWAW7CWKFTZRIBQG4BFPHXAS6WIST2PWRUD',
      memo: 'memo-other',
      referenceId: `ro-other-${runId}`,
      requestHash: hashRequest({ quoteId: `quote-other-${runId}` }),
    })

    // Force the three onto one timestamp carrying microseconds, which is the
    // case that broke: a cursor rounded to milliseconds puts the bound below
    // rows that share the millisecond, and the next page skips them. Ordering
    // then rests entirely on the id tie-break, so paging must still be exact.
    await db.query(
      `UPDATE ramp_orders SET created_at = '2026-01-01 00:00:00.123456+00' WHERE id = ANY($1::uuid[])`,
      [made],
    )

    const walked: Awaited<ReturnType<typeof listRampOrdersForOwner>> = []
    let cursor: { cursorAt: string; id: string } | undefined
    for (let page = 0; page < 10; page += 1) {
      const rows = await listRampOrdersForOwner(db, {
        ownerAddress: address,
        network: 'testnet' as const,
        limit: 1,
        ...(cursor === undefined ? {} : { before: cursor }),
      })
      if (rows.length === 0) break
      walked.push(...rows)
      const last = rows[rows.length - 1]!
      cursor = { cursorAt: last.cursor_at, id: last.id }
    }

    const sample = walked.find((row) => made.includes(row.id))!
    assert(
      sample.cursor_at === '2026-01-01T00:00:00.123456Z',
      `cursor carried ${sample.cursor_at}`,
    )
    // The hazard, asserted rather than described: a Date holds milliseconds, so
    // encoding one would have handed back a bound below the row it came from.
    assert(
      sample.created_at.toISOString() === '2026-01-01T00:00:00.123Z',
      `a Date carries ${sample.created_at.toISOString()}`,
    )

    const seen = walked.map((row) => row.id)
    assert(new Set(seen).size === seen.length, 'a row appeared on two pages')
    for (const id of made) {
      const hits = seen.filter((candidate) => candidate === id).length
      assert(hits === 1, `an order appeared ${hits} times across the pages, expected once`)
    }
    assert(
      seen.every((id) => id !== `order-other-${runId}`),
      "another owner's order leaked into the feed",
    )
    assert(
      walked.every(
        (row, index) =>
          index === 0 ||
          row.created_at.getTime() <= walked[index - 1]!.created_at.getTime(),
      ),
      'the feed is not newest first',
    )

    const payouts = await listRampOrdersForOwner(db, {
      ownerAddress: address,
      network: 'testnet' as const,
      limit: 10,
      direction: 'off',
    })
    assert(payouts.every((row) => row.direction === 'off'), 'direction filter let an on-ramp through')
    assert(payouts.some((row) => row.id === made[2]), 'the payout order is missing from its own filter')

    return { paged: seen.length, payouts: payouts.length }
  })

  await check('sessions revoke and nonces are single use', async () => {
    const session = await createSession(db, {
      id: randomUUID(),
      address,
      network: 'testnet' as const,
      expiresAt: new Date(Date.now() + 60_000),
    })
    const live = await findLiveSession(db, session.id)
    await revokeSession(db, session.id)
    const afterRevoke = await findLiveSession(db, session.id)

    await createNonce(db, {
      address,
      nonce: `n-${runId}`,
      network: 'testnet' as const,
      expiresAt: new Date(Date.now() + 60_000),
      message: `smoke sign-in message for ${address}`,
      purpose: 'sign-in',
    })
    const consumed = await consumeNonce(db, { address, nonce: `n-${runId}`, network: 'testnet' })
    const replayed = await consumeNonce(db, { address, nonce: `n-${runId}`, network: 'testnet' })
    // A challenge issued on one chain must be unknown to the other.
    const otherNetwork = await consumeNonce(db, {
      address,
      nonce: `n-${runId}`,
      network: 'mainnet',
    })
    assert(otherNetwork === null, 'a testnet nonce was readable from mainnet')

    assert(live !== null, 'fresh session not found')
    assert(afterRevoke === null, 'revoked session still accepted')
    assert(consumed !== null, 'nonce was not consumable')
    assert(replayed === null, 'nonce was consumed twice')
    return { sessionRevoked: afterRevoke === null, nonceSingleUse: replayed === null }
  })

  await check('provider events deduplicate on replay', async () => {
    const first = await recordProviderEvent(db, {
      provider: 'fystack',
      eventId: `smoke-${runId}-evt`,
      eventType: 'withdrawal.completed',
      payload: { id: `w-${runId}` },
    })
    const second = await recordProviderEvent(db, {
      provider: 'fystack',
      eventId: `smoke-${runId}-evt`,
      eventType: 'withdrawal.completed',
      payload: { id: `w-${runId}` },
    })
    const processed = await markProviderEventProcessed(db, first.event.id)
    assert(first.inserted, 'first delivery was not recorded')
    assert(!second.inserted, 'replayed delivery was treated as new')
    assert(second.event.id === first.event.id, 'replay produced a second event row')
    assert(processed?.processed_at instanceof Date, 'processed_at not set')
    return { inserted: first.inserted, replayInserted: second.inserted }
  })

  await expectFailure(
    'zero-amount withdrawal is rejected',
    () =>
      createWithdrawalIdempotent(db, {
        ...withdrawalRequest,
        fystackId: `w-zero-${runId}`,
        amount: '0',
        referenceId: `wd-zero-${runId}`,
        requestHash: hashRequest({ amount: '0' }),
        status: 'PENDING_APPROVAL',
      }),
    (error) => isCheckViolation(error, 'withdrawals_amount_positive'),
  )

  await expectFailure(
    'a second wallet cannot claim the same chain address',
    () =>
      createWalletIdempotent(db, {
        ...walletRequest,
        fystackWalletId: randomUUID(),
        referenceId: `prov-dup-${runId}`,
        requestHash: hashRequest({ dup: true }),
      }),
    (error) => isUniqueViolation(error, 'wallets_network_chain_address_key'),
  )

  await expectFailure(
    'username charset is enforced',
    () => updateProfile(db, address, { username: 'Bad Name!' }),
    (error) => isCheckViolation(error, 'profiles_username_format'),
  )

  await cleanup(db)

  await check('cleanup cascaded from profiles', async () => {
    const rows = await db.query<{ wallets: string; withdrawals: string; orders: string }>(
      `SELECT
         (SELECT count(*) FROM wallets      WHERE owner_address = $1)::text AS wallets,
         (SELECT count(*) FROM withdrawals  WHERE owner_address = $1)::text AS withdrawals,
         (SELECT count(*) FROM ramp_orders  WHERE owner_address = $1)::text AS orders`,
      [address],
    )
    const counts = rows[0]!
    assert(counts.wallets === '0', `${counts.wallets} wallet rows survived cleanup`)
    assert(counts.withdrawals === '0', `${counts.withdrawals} withdrawal rows survived cleanup`)
    assert(counts.orders === '0', `${counts.orders} ramp order rows survived cleanup`)
    return counts
  })
} finally {
  await db.close()
}

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
