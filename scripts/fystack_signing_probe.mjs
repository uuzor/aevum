#!/usr/bin/env node
/**
 * Probe whether Fystack's Web3 signing endpoints accept Stellar payloads.
 *
 * Docs list EVM + Tron only, but the docs and OpenAPI spec have both been
 * proven stale for Stellar (Stellar networks/assets are live while the spec
 * has zero stellar mentions), so this tests empirically.
 *
 *   node --env-file=.env scripts/fystack_signing_probe.mjs
 *
 * Requires "Web3 Signing" to be enabled on the wallet in the dashboard,
 * otherwise every call returns 403 code 2414.
 */

import crypto from 'node:crypto'
import {
  Account,
  Asset,
  Contract,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  Address,
} from '@stellar/stellar-sdk'

const BASE = process.env.FYSTACK_BASE_URL.replace(/\/$/, '')
const API_KEY = process.env.FYSTACK_API_KEY
const API_SECRET = process.env.FYSTACK_API_SECRET
const WALLET = process.env.FYSTACK_WALLET_ID
const ADDR = process.env.FYSTACK_STELLAR_ADDRESS

function sign(method, path, body) {
  const ts = String(Math.floor(Date.now() / 1000))
  const msg = `method=${method}&path=${path}&timestamp=${ts}&body=${body}`
  const digest = crypto.createHmac('sha256', API_SECRET).update(msg).digest('hex')
  return { ts, sig: Buffer.from(digest).toString('base64') }
}

async function call(method, route, bodyObj) {
  const body = bodyObj
    ? JSON.stringify(bodyObj, Object.keys(bodyObj).sort())
    : ''
  const path = `/api/v1${route}`
  const { ts, sig } = sign(method, path, body)
  const res = await fetch(BASE + route, {
    method,
    headers: {
      'ACCESS-API-KEY': API_KEY,
      'ACCESS-TIMESTAMP': ts,
      'ACCESS-SIGN': sig,
      'Content-Type': 'application/json',
    },
    body: body || undefined,
  })
  const text = await res.text()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = { raw: text.slice(0, 200) }
  }
  return { status: res.status, body: parsed }
}

// Build a real unsigned Stellar envelope so we can test XDR-carrying shapes.
function buildPaymentXdr() {
  const account = new Account(ADDR, '0')
  const tx = new TransactionBuilder(account, {
    fee: '1000000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: ADDR,
        asset: Asset.native(),
        amount: '0.0000001',
      })
    )
    .setTimeout(30)
    .build()
  return tx.toXDR()
}

function buildSorobanInvokeXdr() {
  // Calls the USDC SAC `transfer` shape without needing a live ledger read.
  const account = new Account(ADDR, '0')
  // Fystack's asset_id is a UUID, not a SAC contract id. Derive the SAC id
  // from the classic asset instead.
  const usdc = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
  const contract = new Contract(usdc.contractId(Networks.TESTNET))
  const tx = new TransactionBuilder(account, {
    fee: '1000000',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      contract.call(
        'transfer',
        new Address(ADDR).toScVal(),
        new Address(ADDR).toScVal(),
        nativeToScVal(1n, { type: 'i128' })
      )
    )
    .setTimeout(30)
    .build()
  return tx.toXDR()
}

const paymentXdr = buildPaymentXdr()
let invokeXdr
try {
  invokeXdr = buildSorobanInvokeXdr()
} catch (e) {
  console.log(`(could not build Soroban invoke XDR: ${e.message})`)
}

const signRaw = `/web3/transaction/${WALLET}/signRaw`
const signMsg = `/web3/${WALLET}/sign`

const probes = [
  // Does it even accept the Stellar chain id?
  ['chainId only', { chainId: '1002' }],
  ['chainId numeric', { chainId: 1002 }],
  ['stellar from/to/value', { chainId: '1002', from: ADDR, to: ADDR, value: '1' }],
  ['+ data 0x', { chainId: '1002', from: ADDR, to: ADDR, value: '1', data: '0x' }],
  // XDR-carrying shapes
  ['xdr field (payment)', { chainId: '1002', xdr: paymentXdr }],
  ['transaction field', { chainId: '1002', transaction: paymentXdr }],
  ['data = xdr', { chainId: '1002', data: paymentXdr }],
  ['envelope field', { chainId: '1002', envelope_xdr: paymentXdr }],
  ...(invokeXdr
    ? [
        ['xdr field (soroban invoke)', { chainId: '1002', xdr: invokeXdr }],
        ['data = soroban invoke', { chainId: '1002', data: invokeXdr }],
      ]
    : []),
]

console.log(`Fystack Stellar signing probe`)
console.log(`  wallet : ${WALLET}`)
console.log(`  address: ${ADDR}`)
console.log()

let blocked = false
for (const [label, body] of probes) {
  const { status, body: resp } = await call('POST', signRaw, body)
  const note = resp?.message ?? JSON.stringify(resp).slice(0, 110)
  console.log(`signRaw  ${label.padEnd(28)} -> ${status}  ${note}`)
  if (resp?.code === 2414) blocked = true
  await new Promise((r) => setTimeout(r, 1100))
}

// Message-signing shape, incl. the undocumented-but-in-spec enum values.
for (const method of ['personal_sign', 'stellar_signMessage', 'solana_signMessage']) {
  const { status, body: resp } = await call('POST', signMsg, {
    method,
    message: paymentXdr.slice(0, 64),
    chain_id: 1002,
  })
  const note = resp?.message ?? JSON.stringify(resp).slice(0, 110)
  console.log(`/sign    ${method.padEnd(28)} -> ${status}  ${note}`)
  if (resp?.code === 2414) blocked = true
  await new Promise((r) => setTimeout(r, 1100))
}

if (blocked) {
  console.log(`
RESULT: blocked before payload validation.
"Web3 signing is disabled for this wallet" (code 2414).
Enable it in the dashboard: enterprise-sandbox.fystack.io -> wallet
${WALLET} -> Settings -> Web3 Signing -> Update -> confirm.
Then re-run this script; the error messages will reveal the real schema.`)
}
