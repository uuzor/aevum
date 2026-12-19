// The operator half of swap fees: deploy the provider-fee collector once, read
// what it has accrued, and claim it to the treasury.
//
// The collector is what makes a swap earn anything. The SDEX path payment has no
// fee hook, so a swap routed there is free; a swap routed through this contract
// leaves `feeFraction / feeDenominator` of its output behind, and only the
// operator can claim it.
//
// The fee destination is baked in at deploy time and cannot be changed, not even
// by the operator. Deploy once, with the treasury address you intend to keep.
//
// Run:
//   AQUA_OPERATOR_SECRET=S... npm run collector:deploy
//   npm run collector:status
//   npm run collector:claim -- native
//   npm run collector:claim -- USDC:GBBD47IF...
import { Asset, AquariusClient } from '@aquariusdefi/sdk'
import { Keypair } from '@stellar/stellar-sdk'

const NETWORK = process.env.AQUA_NETWORK?.trim() === 'mainnet' ? 'mainnet' : 'testnet'
const FEE_BPS = Number(process.env.AQUA_FEE_BPS?.trim() ?? '30')

function secret(): string {
  const value = process.env.AQUA_OPERATOR_SECRET?.trim() ?? ''
  if (value === '') {
    throw new Error('set AQUA_OPERATOR_SECRET (S...) — the account that will operate and claim the collector')
  }
  return value
}

function collectorAddress(): string {
  const value = process.env.AQUA_COLLECTOR?.trim() ?? ''
  if (!/^C[A-Z2-7]{55}$/.test(value)) {
    throw new Error('set AQUA_COLLECTOR (C...) — printed by `npm run collector:deploy`')
  }
  return value
}

/** `native`, `USDC:GISSUER...`, or a C... contract id. */
function parseAsset(raw: string): Asset | string {
  if (raw === 'native' || raw === 'XLM') return Asset.native()
  if (/^C[A-Z2-7]{55}$/.test(raw)) return raw
  const [code, issuer] = raw.split(':')
  if (code === undefined || issuer === undefined || !/^G[A-Z2-7]{55}$/.test(issuer)) {
    throw new Error(`not an asset: ${raw} (use native, CODE:G..., or a C... contract id)`)
  }
  return Asset.classic(code, issuer)
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'status'
  const aqua = new AquariusClient({ network: NETWORK, signer: Keypair.fromSecret(secret()) })

  if (command === 'deploy') {
    await aqua.fundWithFriendbot().catch(() => undefined)
    const feeDestination = process.env.AQUA_FEE_DESTINATION?.trim()
    const collector = await aqua.deployFeeCollector({
      maxFeeFraction: FEE_BPS,
      feeDenominator: 10_000,
      ...(feeDestination === undefined ? {} : { feeDestination }),
    })
    console.log(`collector   ${collector.address}`)
    console.log(`destination ${await collector.feeDestination()} (immutable)`)
    console.log(`max fee     ${(await collector.maxFeeFraction()) / 100}%`)
    console.log(`\nadd to web/.env.local:\nNEXT_PUBLIC_AQUA_FEE_COLLECTOR=${collector.address}`)
    return
  }

  const collector = aqua.feeCollector(collectorAddress())

  if (command === 'status') {
    console.log(`collector   ${collector.address}`)
    console.log(`destination ${await collector.feeDestination()}`)
    console.log(`max fee     ${(await collector.maxFeeFraction()) / 100}%`)
    const tokens = (process.env.AQUA_CLAIM_TOKENS ?? 'native').split(',').map((t) => t.trim())
    for (const token of tokens) {
      const owed = await collector.balance(parseAsset(token))
      console.log(`owed        ${owed.toString()} (raw) ${token}`)
    }
    return
  }

  if (command === 'claim') {
    const token = process.argv[3] ?? 'native'
    const claimed = await collector.claim(parseAsset(token))
    console.log(`claimed ${claimed.amountIn.toString()} → paid ${claimed.amountOut.toString()} to the destination`)
    console.log(`tx ${claimed.txHash}`)
    return
  }

  throw new Error(`unknown command: ${command} (deploy | status | claim)`)
}

await main()
