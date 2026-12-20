// Live check of the integration layer against both sandboxes.
// Run: node --env-file=.env scripts/integrations_smoke.ts
import {
  createIntegrations,
  decodeDepositTransaction,
  isIntegrationError,
  loadIntegrationsConfig,
} from '../src/integrations/index.ts'

const VIETQR_SANDBOX =
  '00020101021238600010A00000072701300006970407011697040000000000180208QRIBFTTA53037045802VN63047A5B'

// Captured from a live placeOrder; used to prove the XDR decoder without
// creating another order.
const SAMPLE_DEPOSIT_XDR =
  'AAAAAgAAAACQq3SHr3+PwWfWb6HByenfvDCTnb48wmuVKZTonQ8AtAAAAGQAX8szAAAABQAAAAEAAAAAAAAAAAAAAABrI79oAAAAAQAAAAwyMmY2OGMxYmI4NzAAAAABAAAAAAAAAAEAAAAAibSr7fWuEZDmXtomvsC3xWUWeYoDA3Alee4JesiU9PsAAAABVVNEQwAAAABCPn0F8uyvv+wZKyFaPxvpau242OcCVKvjQT4CB95WsgAAAAAAk9PtAAAAAAAAAAA='

let failures = 0

async function check<T>(name: string, fn: () => Promise<T> | T): Promise<T | undefined> {
  try {
    const value = await fn()
    console.log(`PASS ${name}`)
    console.log(`     ${JSON.stringify(value).slice(0, 300)}`)
    return value
  } catch (error) {
    failures += 1
    const detail = isIntegrationError(error)
      ? { integration: error.integration, code: error.code, http: error.httpStatus, message: error.message }
      : { message: error instanceof Error ? error.message : String(error) }
    console.log(`FAIL ${name}`)
    console.log(`     ${JSON.stringify(detail)}`)
    return undefined
  }
}

const config = await check('loadIntegrationsConfig', () => {
  const loaded = loadIntegrationsConfig()
  return {
    fystack: { baseUrl: loaded.fystack.baseUrl, workspaceId: loaded.fystack.workspaceId },
    gaian: { environment: loaded.gaian.environment, baseUrl: loaded.gaian.baseUrl ?? 'sdk-default' },
  }
})

if (config === undefined) {
  console.log('\nconfig invalid — stopping')
  process.exit(1)
}

const integrations = createIntegrations()
const walletId = process.env.FYSTACK_WALLET_ID
const stellarAddress = process.env.FYSTACK_STELLAR_ADDRESS

if (walletId !== undefined) {
  const balances = await check('fystack.listBalances', () => integrations.fystack.listBalances(walletId))
  if (balances !== undefined) {
    const relevant = balances
      .filter((balance) => balance.network_code.startsWith('STELLAR'))
      .map((balance) => ({ symbol: balance.symbol, available: balance.available_balance }))
    console.log(`     stellar balances: ${JSON.stringify(relevant)}`)
  }

  await check('fystack.getDepositAddress', () =>
    integrations.fystack.getDepositAddress(walletId, {
      assetId: process.env.FYSTACK_STELLAR_XLM_ASSET_ID ?? '',
    }),
  )

  await check('fystack.getWorkspaceBalances', async () => {
    const totals = await integrations.fystack.getWorkspaceBalances(['XLM', 'USDC'])
    return totals.map((t) => `${t.symbol}: ${t.total_balance} across ${t.total_wallet_count} wallet(s)`)
  })

  await check('fystack.listWallets (known empty for api-key auth)', async () => {
    const wallets = await integrations.fystack.listWallets({ includeDisabled: true })
    return { count: wallets.length }
  })

  await check('fystack.listPolicies', async () => {
    const policies = await integrations.fystack.listPolicies()
    return policies.map((policy) => ({
      name: policy.name,
      status: policy.status,
      wallets: (policy.wallet_ids ?? []).length,
      rules: (policy.rules ?? []).map((rule) => `${rule.effect} ${rule.trigger_action}`),
    }))
  })
}

await check('gaian.decodeDepositTransaction (offline)', () => decodeDepositTransaction(SAMPLE_DEPOSIT_XDR))

if (stellarAddress !== undefined) {
  const user = await check('gaian.getUserByWallet', async () => {
    const found = await integrations.gaian.getUserByWallet(stellarAddress)
    return { id: found.id, kycStatus: found.kycStatus, nationality: found.nationality }
  })

  if (user !== undefined) {
    await check('gaian.quote (20,000 VND)', async () => {
      const quote = await integrations.gaian.quote({
        userId: user.id,
        qrString: VIETQR_SANDBOX,
        amount: 20000,
        country: 'VN',
        chainId: 148,
        settlementCurrency: 'USDC',
      })
      return {
        quoteId: quote.quoteId,
        fiat: `${quote.fiatAmount} ${quote.fiatCurrency}`,
        settlement: `${quote.settlementAmount} ${quote.settlementCurrency}`,
        rate: quote.exchangeRate,
      }
    })

    await check('gaian.getMarkets', async () => {
      const markets = await integrations.gaian.getMarkets(user.id)
      return Object.entries(markets).map(([country, value]) => `${country}:${value.status}`)
    })

    // Creates a real order that expires on its own. Opt-in because it is a write.
    if (process.argv.includes('--order')) {
      await check('gaian.placeOrder (verified deposit)', async () => {
        const quote = await integrations.gaian.quote({
          userId: user.id,
          qrString: VIETQR_SANDBOX,
          amount: 20000,
          country: 'VN',
          chainId: 148,
          settlementCurrency: 'USDC',
        })
        const order = await integrations.gaian.placeOrder(quote.quoteId)
        return {
          orderId: order.orderId,
          statusLabel: order.statusLabel,
          settlement: `${order.settlementAmount} ${order.settlementCurrency}`,
          memo: order.memo,
          destinationMatches: order.deposit.destination === order.depositAddress,
          amountMatches: order.deposit.amount === order.settlementAmount,
        }
      })
    }
  }
}

console.log(`\n${failures === 0 ? 'all checks passed' : `${failures} check(s) failed`}`)
process.exit(failures === 0 ? 0 : 1)
