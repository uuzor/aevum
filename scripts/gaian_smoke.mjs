// Gaian sandbox smoke test — read-only checks only.
// Run: node --env-file=.env scripts/gaian_smoke.mjs
import { GaianClient, GaianError } from '@gaian-network/sdk'

const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// sandbox.gaian.network is behind Cloudflare; a default client UA gets 403/1010.
const fetchWithUA = (input, init = {}) =>
  fetch(input, { ...init, headers: { ...(init.headers ?? {}), 'User-Agent': UA } })

const client = new GaianClient({
  apiKey: process.env.GAIAN_API_KEY,
  secretKey: process.env.GAIAN_SECRET_KEY,
  environment: 'sandbox',
  fetch: fetchWithUA,
})

const VIETQR_SANDBOX =
  '00020101021238600010A00000072701300006970407011697040000000000180208QRIBFTTA53037045802VN63047A5B'

const results = []

async function check(name, fn) {
  try {
    const value = await fn()
    results.push({ name, ok: true, value })
    console.log(`PASS ${name}`)
    console.log(`     ${JSON.stringify(value).slice(0, 400)}`)
  } catch (err) {
    const e =
      err instanceof GaianError
        ? { code: err.code, status: err.statusCode, message: err.message }
        : { message: String(err?.message ?? err) }
    results.push({ name, ok: false, value: e })
    console.log(`FAIL ${name}`)
    console.log(`     ${JSON.stringify(e).slice(0, 400)}`)
  }
}

console.log('Gaian sandbox smoke test')
console.log(`  apiKey: ${process.env.GAIAN_API_KEY?.length} chars`)
console.log(`  secret: ${process.env.GAIAN_SECRET_KEY?.length} chars`)
console.log()

// 1. Authenticated, read-only, no side effects. Proves the HMAC signature verifies.
await check('getOrganizationBalance (auth check)', () => client.getOrganizationBalance())

// 2. Exercises the payment read path with Gaian's documented sandbox VietQR.
await check('parseQr (VietQR sandbox string)', () =>
  client.parseQr({ qrString: VIETQR_SANDBOX, country: 'VN' })
)

const failed = results.filter((r) => !r.ok).length
console.log()
console.log(`${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
