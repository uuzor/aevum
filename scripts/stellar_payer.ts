// Prepares the payer account used to prove the paid leg: an account that can
// hold and send testnet USDC. Idempotent, so it is safe to re-run.
//
//   1. loads the keypair from secrets/stellar-payer.json, generating it once
//   2. funds the account from friendbot if it does not exist yet
//   3. adds a USDC trustline if it is missing
//   4. prints the address and balances, never the secret
//
// `--buy <usdc>` additionally buys that much USDC from the testnet DEX with
// friendbot XLM, for when the faucet is slow or refuses. It is real USDC from
// the same issuer, bought at the best ask with a buffer on both sides.
//
// Run: node scripts/stellar_payer.ts [--buy 60]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { buildSwapTransaction, quoteSwap } from '../src/stellar/swap.ts'

const HORIZON = 'https://horizon-testnet.stellar.org'
const FRIENDBOT = 'https://friendbot.stellar.org'
const KEY_PATH = 'secrets/stellar-payer.json'

// Circle's testnet USDC, read back from a live account rather than assumed.
const USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
const TRUST_LIMIT = '1000000'

function loadOrCreateKeypair(): { keypair: Keypair; created: boolean } {
  if (existsSync(KEY_PATH)) {
    const stored = JSON.parse(readFileSync(KEY_PATH, 'utf8')) as { secret: string }
    return { keypair: Keypair.fromSecret(stored.secret), created: false }
  }

  const keypair = Keypair.random()
  mkdirSync('secrets', { recursive: true })
  writeFileSync(
    KEY_PATH,
    JSON.stringify({ publicKey: keypair.publicKey(), secret: keypair.secret() }, null, 2),
    { mode: 0o600 },
  )
  return { keypair, created: true }
}

async function fund(pub: string): Promise<void> {
  const response = await fetch(`${FRIENDBOT}?addr=${encodeURIComponent(pub)}`)
  // Friendbot answers 400 for an account it already funded, which is not a failure.
  if (!response.ok && response.status !== 400) {
    throw new Error(`friendbot said ${response.status}: ${(await response.text()).slice(0, 200)}`)
  }
}

function usdcLine(account: Horizon.AccountResponse) {
  // A balance line can also be a liquidity pool, which carries no asset code.
  for (const entry of account.balances) {
    if (!('asset_code' in entry)) continue
    if (entry.asset_code === 'USDC' && entry.asset_issuer === USDC.getIssuer()) return entry
  }
  return undefined
}

async function buyUsdc(
  server: Horizon.Server,
  keypair: Keypair,
  account: Horizon.AccountResponse,
  want: number,
): Promise<void> {
  // Quote a probe first to learn the rate, then quote the amount that actually
  // buys the target. Path finding is the only trustworthy rate here.
  const probe = await quoteSwap(server, {
    send: Asset.native(),
    receive: USDC,
    sendAmount: '10',
  })
  const perXlm = Number(probe.expectedReceive) / 10
  if (!(perXlm > 0)) throw new Error('path finding returned no USDC for 10 XLM')

  // 3% over, so a book that moved between the two calls still fills above target.
  const sendAmount = ((want / perXlm) * 1.03).toFixed(7)
  const quote = await quoteSwap(server, { send: Asset.native(), receive: USDC, sendAmount })

  const transaction = buildSwapTransaction({
    account,
    destination: keypair.publicKey(),
    quote,
    networkPassphrase: Networks.TESTNET,
  })
  transaction.sign(keypair)
  await server.submitTransaction(transaction)
  console.log(
    `bought       ${quote.sendAmount} XLM for up to ${quote.expectedReceive} USDC (floor ${quote.minimumReceive})`,
  )
}

async function main(): Promise<void> {
  const { keypair, created } = loadOrCreateKeypair()
  const pub = keypair.publicKey()
  const server = new Horizon.Server(HORIZON)

  console.log(`keypair      ${created ? 'generated' : 'loaded'} ${KEY_PATH}`)
  console.log(`address      ${pub}`)

  let account: Horizon.AccountResponse
  try {
    account = await server.loadAccount(pub)
    console.log('account      exists')
  } catch (error) {
    const status = (error as { response?: { status?: number } }).response?.status
    if (status !== 404) throw error
    console.log('account      absent, asking friendbot for XLM')
    await fund(pub)
    account = await server.loadAccount(pub)
    console.log('account      funded')
  }

  const before = usdcLine(account)
  if (before === undefined) {
    const transaction = new TransactionBuilder(account, {
      fee: '100000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.changeTrust({ asset: USDC, limit: TRUST_LIMIT }))
      .setTimeout(60)
      .build()
    transaction.sign(keypair)
    await server.submitTransaction(transaction)
    console.log(`trustline    created, limit ${TRUST_LIMIT} USDC`)
    account = await server.loadAccount(pub)
  } else {
    console.log(`trustline    already present, limit ${before.limit ?? 'unset'}`)
  }

  const buyIndex = process.argv.indexOf('--buy')
  if (buyIndex !== -1) {
    const want = Number(process.argv[buyIndex + 1])
    if (!Number.isFinite(want) || want <= 0) throw new Error('--buy wants a positive USDC amount')
    await buyUsdc(server, keypair, account, want)
    account = await server.loadAccount(pub)
  }

  const line = usdcLine(account)
  const native = account.balances.find((entry) => entry.asset_type === 'native')
  console.log(`XLM          ${native?.balance ?? '0'}`)
  console.log(`USDC         ${line?.balance ?? '0'} (${USDC.getCode()}:${USDC.getIssuer()})`)
  console.log(`network      testnet, ${HORIZON}`)
  console.log('')
  console.log(`Send testnet USDC to ${pub}`)
}

await main()
