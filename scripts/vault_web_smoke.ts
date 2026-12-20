// Proves the browser's vault client works, against the live testnet vault, with
// no mocks: read the vault, deposit, read the position back, withdraw.
//
//   npm run vault:web-smoke
//
// The point of this script is authorisation. The deposit is signed by a plain
// keypair adapter that can only sign an envelope — it cannot sign a Soroban
// auth entry, exactly like Cavos — so if this passes, the Earn screen's write
// path works with the wallet the app actually has.
import { readFileSync } from 'node:fs'
import { Networks } from '@stellar/stellar-sdk'
import {
  depositToVault,
  readVault,
  readVenueApr,
  withdrawFromVault,
} from '../web/src/aevum/stellar/vault.ts'
import { KeypairWalletAdapter } from '../web/src/aevum/stellar/wallet.ts'

const RPC_URL = 'https://soroban-testnet.stellar.org'
const PASSPHRASE = Networks.TESTNET
// Deployed by `npm run vault:smoke`; XLM reserve, one Blend adapter venue.
const VAULT = process.env.AEVUM_VAULT_TESTNET ?? 'CBPT5DEEODC6GTNUGSSQ724Z7C7T7Z4LUMXVE3WAPUQW76AE5VIXTMTN'

const STROOPS = 10_000_000n
const xlm = (value: bigint) => (Number(value) / Number(STROOPS)).toFixed(7)

async function main() {
  const stored = JSON.parse(readFileSync('secrets/stellar-payer.json', 'utf8')) as { secret: string }
  const wallet = new KeypairWalletAdapter(stored.secret, PASSPHRASE)
  const { address } = await wallet.connect()

  const config = { rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE, vault: VAULT }
  console.log(`\nvault ${VAULT}\nuser  ${address}\n`)

  const before = await readVault(config, { source: address, user: address })
  console.log('before')
  console.log(`  total assets   ${xlm(before.totalAssets)}`)
  console.log(`  price/share    ${before.pricePerShare}`)
  console.log(`  my shares      ${before.position?.shares ?? 0n}`)
  console.log(`  venues         ${before.venues.join(', ') || 'none'}`)

  for (const venue of before.venues) {
    const apr = await readVenueApr(config, address, venue)
    console.log(`  ${venue.slice(0, 8)}… apr  ${apr === null ? 'unavailable' : `${(Number(apr) / 1e5).toFixed(4)}%`}`)
  }

  const amount = 5n * STROOPS
  console.log(`\ndeposit ${xlm(amount)}`)
  const deposit = await depositToVault(config, { from: address, amount, wallet })
  console.log(`  minted ${deposit.shares} shares in ${deposit.hash}`)

  const after = await readVault(config, { source: address, user: address })
  console.log('\nafter')
  console.log(`  total assets   ${xlm(after.totalAssets)}`)
  console.log(`  my shares      ${after.position?.shares ?? 0n}`)
  console.log(`  my assets      ${xlm(after.position?.assets ?? 0n)}`)

  const expected = (before.position?.shares ?? 0n) + deposit.shares
  if ((after.position?.shares ?? 0n) !== expected) {
    throw new Error(`the vault reports ${after.position?.shares ?? 0n} shares, expected ${expected}`)
  }

  console.log('\nwithdraw everything')
  // Everything, not just this run's shares: a failed earlier attempt may have
  // left a position behind, and the point is to end at zero.
  const held = after.position?.shares ?? 0n
  const out = await withdrawFromVault(config, { from: address, to: address, shares: held, wallet })
  const final = await readVault(config, { source: address, user: address })
  console.log(`  ${xlm(out.assets)} out in ${out.hash}`)
  console.log(`  my shares now  ${final.position?.shares ?? 0n}`)

  if ((final.position?.shares ?? 0n) !== 0n) throw new Error('shares left behind after a full withdrawal')
  console.log('\npassed — signed envelope only, no auth-entry signature, no mocks\n')
}

main().catch((error: unknown) => {
  console.error(`\nfailed: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
