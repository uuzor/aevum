// Proves the browser's batch sender works, against live testnet, with no mocks:
// two recipients in one transaction, one of them a brand new account, then a
// second batch that pays the same address twice to prove the rows are merged.
//
//   npm run batch:web-smoke
//
// The transaction is signed by a plain keypair adapter, which is the same
// capability the embedded wallet has — one envelope signature, no auth entries.
import { existsSync, readFileSync } from 'node:fs'
import { Keypair, Networks } from '@stellar/stellar-sdk'

const PASSPHRASE = Networks.TESTNET
const STROOPS = 10_000_000n
const xlm = (value: bigint) => (Number(value) / Number(STROOPS)).toFixed(7)

function expect(condition: boolean, message: string) {
  if (!condition) throw new Error(message)
}

async function main() {
  // The batch module reaches the app's config, which refuses to start without
  // the same environment the browser gets.
  if (existsSync('web/.env.local')) process.loadEnvFile('web/.env.local')
  const { submitBatchTransfer, mergeRecipients } = await import('../web/src/aevum/stellar/batch.ts')
  const { loadAccount } = await import('../web/src/aevum/stellar/account.ts')
  const { KeypairWalletAdapter } = await import('../web/src/aevum/stellar/wallet.ts')

  const stored = JSON.parse(readFileSync('secrets/stellar-payer.json', 'utf8')) as { secret: string }
  const wallet = new KeypairWalletAdapter(stored.secret, PASSPHRASE)
  const { address } = await wallet.connect()

  // A fresh account: it does not exist on the ledger, so paying it must create
  // it rather than pay it.
  const fresh = Keypair.random()
  const other = Keypair.random()
  console.log(`\npayer   ${address}`)
  console.log(`new     ${fresh.publicKey()}`)
  console.log(`new     ${other.publicKey()}`)

  const merged = mergeRecipients([
    { destination: fresh.publicKey(), amount: 1_000_0000n },
    { destination: fresh.publicKey(), amount: 500_0000n },
  ])
  expect(merged.length === 1 && merged[0]!.amount === 1_500_0000n, 'duplicate rows should merge into one sum')
  console.log('\nmerge: two rows to one address became one row of 1.5000000 XLM')

  const first = await submitBatchTransfer({
    from: address,
    wallet,
    asset: null,
    recipients: [
      { destination: fresh.publicKey(), amount: 1_500_0000n },
      { destination: other.publicKey(), amount: 1_250_0000n },
      { destination: fresh.publicKey(), amount: 250_0000n },
    ],
  })

  console.log(`\nsent ${first.paid.length} ops in one transaction: ${first.hash}`)
  console.log(`  total        ${xlm(first.total)} XLM`)
  console.log(`  created      ${first.created.length} account(s)`)
  expect(first.paid.length === 2, `three rows to two addresses should be two ops, got ${first.paid.length}`)
  expect(first.total === 3_000_0000n, `total should be 3 XLM, got ${xlm(first.total)}`)
  expect(first.created.length === 2, 'both new addresses should have been created by the batch')

  const opened = await loadAccount(fresh.publicKey())
  const openedOther = await loadAccount(other.publicKey())
  expect(opened.exists && openedOther.exists, 'both new accounts should exist after the batch')
  console.log(`  new account  exists with ${xlm(opened.xlm)} XLM`)
  console.log(`  new account  exists with ${xlm(openedOther.xlm)} XLM`)

  // Now that it exists, the same address is a plain payment.
  const second = await submitBatchTransfer({
    from: address,
    wallet,
    asset: null,
    recipients: [{ destination: fresh.publicKey(), amount: 500_0000n }],
  })
  console.log(`\nsecond batch in ${second.hash}: ${xlm(second.total)} XLM to an existing account`)
  expect(second.created.length === 0, 'an existing account must not be created again')

  // A batch that names this wallet itself is refused before signing.
  let refused = ''
  try {
    await submitBatchTransfer({
      from: address,
      wallet,
      asset: null,
      recipients: [{ destination: address, amount: 1_000_0000n }],
    })
  } catch (cause) {
    refused = cause instanceof Error ? cause.message : String(cause)
  }
  expect(refused.includes('own address'), `paying yourself should be refused, got: ${refused}`)
  console.log(`\nrefused as expected: ${refused}`)

  console.log('\npassed — one signature, two operations, no mocks')
}

main().catch((error: unknown) => {
  console.error(`\nfailed: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
