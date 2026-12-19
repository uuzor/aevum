/**
 * What a scanned code is, and where it goes.
 *
 * Three kinds reach a camera in the wild: a Stellar account id, a SEP-7 payment
 * URI, and a merchant QR (EMVCo, which is what VietQR and QR Ph are). The last
 * one is not a Stellar thing at all — it is a local bank payload that Gaian
 * quotes — so it must never be mistaken for an address.
 */
import { StrKey } from '@stellar/stellar-sdk'

export type ScanKind = 'stellar-address' | 'stellar-uri' | 'merchant-qr' | 'unknown'

export interface ScanRoute {
  kind: ScanKind
  /** Where the app goes next. Null for `unknown`. */
  href: string | null
  payload: string
  /** A one-line description of what was found, for the sheet. */
  summary: string
}

const MERCHANT_QR_PREFIX = /^(000201|0002)/

export function isStellarAddress(value: string): boolean {
  const trimmed = value.trim()
  return trimmed.length === 56 && StrKey.isValidEd25519PublicKey(trimmed)
}

/** `web+stellar:pay?destination=G…&amount=10&memo=invoice+1` */
function parseStellarUri(value: string): { href: string; summary: string } | null {
  const trimmed = value.trim()
  if (!/^web\+stellar:/i.test(trimmed)) return null

  let url: URL
  try {
    url = new URL(trimmed.replace(/^web\+stellar:/i, 'https://sep7.invalid/'))
  } catch {
    return null
  }

  const destination = url.searchParams.get('destination') ?? url.searchParams.get('payee')
  if (destination === null || !isStellarAddress(destination)) return null

  const amount = url.searchParams.get('amount')
  const assetCode = url.searchParams.get('asset_code')
  const params = new URLSearchParams({ to: destination })
  if (amount !== null && /^\d+(\.\d{1,7})?$/.test(amount)) params.set('amount', amount)
  const memo = url.searchParams.get('memo')
  if (memo !== null && memo !== '') params.set('memo', memo)

  const shown = amount === null ? 'A payment request' : `A request for ${amount} ${assetCode ?? 'XLM'}`
  return { href: `/send?${params.toString()}`, summary: shown }
}

/**
 * EMVCo payloads are TLV: `00` is the format indicator and `01` the point of
 * init. Those two tags are enough to route a code to the ramp, and anything
 * else is refused instead of sent to a vendor that answers with a 400 the user
 * cannot act on.
 */
export function looksLikeMerchantQr(value: string): boolean {
  const trimmed = value.trim()
  if (!MERCHANT_QR_PREFIX.test(trimmed) || trimmed.length < 20) return false
  return /^[0-9A-Z]+$/.test(trimmed.slice(0, 40))
}

export function classifyScan(raw: string): ScanRoute {
  const payload = raw.trim()

  if (isStellarAddress(payload)) {
    return {
      kind: 'stellar-address',
      href: `/send?to=${encodeURIComponent(payload)}`,
      payload,
      summary: 'A Stellar account — sending pays it directly',
    }
  }

  const uri = parseStellarUri(payload)
  if (uri !== null) {
    return { kind: 'stellar-uri', href: uri.href, payload, summary: uri.summary }
  }

  if (looksLikeMerchantQr(payload)) {
    return {
      kind: 'merchant-qr',
      href: `/pay?qr=${encodeURIComponent(payload)}`,
      payload,
      summary: 'A merchant code — paying it quotes in your local currency',
    }
  }

  return { kind: 'unknown', href: null, payload, summary: 'Not a Stellar address or a payment code' }
}
