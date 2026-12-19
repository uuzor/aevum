import type { FastifyInstance } from 'fastify'
import { isEd25519Address } from '../../auth/signature.ts'
import { requireBearer } from '../bearer.ts'
import type { AppDependencies } from '../deps.ts'
import { ValidationError } from '../errors.ts'
import { optionalString } from '../validate.ts'
import { requireIdempotencyKey } from '../idempotency.ts'
import { createRateLimiter, enforceRateLimit } from '../rate-limit.ts'
import { ISO_3166_ALPHA_2_CODES } from '@gaian-network/sdk'
import { asObject, requiredString } from '../validate.ts'

const WINDOW_MS = 5 * 60 * 1000
const TX_HASH_PATTERN = /^[0-9a-f]{64}$/i

export function registerRampRoutes(app: FastifyInstance, deps: AppDependencies): void {
  // Creating a user is a vendor-side write that can never be undone, so it is
  // the tightest limit here.
  const userPerOwner = createRateLimiter({ limit: 10, windowMs: WINDOW_MS })
  // Every link mints a new Didit session; the client only needs one per attempt.
  const linkPerOwner = createRateLimiter({ limit: 10, windowMs: WINDOW_MS })
  // The client polls status while the user is inside the hosted flow. The
  // service serves readings younger than 5s from cache, so this bounds the
  // caller, not the vendor.
  const readPerOwner = createRateLimiter({ limit: 120, windowMs: WINDOW_MS })
  const marketsPerOwner = createRateLimiter({ limit: 60, windowMs: WINDOW_MS })
  // Each quote is a vendor call and the user edits the amount as they type, so
  // the limit has to be loose enough for a real form but not for a script.
  const quotePerOwner = createRateLimiter({ limit: 60, windowMs: WINDOW_MS })
  // An order is a vendor-side write that the user then has to pay for.
  const orderPerOwner = createRateLimiter({ limit: 20, windowMs: WINDOW_MS })
  const verifyPerOwner = createRateLimiter({ limit: 20, windowMs: WINDOW_MS })
  // Linking is a vendor write plus a signature check, and a user does it once.
  const walletLinkPerOwner = createRateLimiter({ limit: 10, windowMs: WINDOW_MS })
  // The bank list is static per country and the client caches it, so it needs
  // only enough headroom for a country switch.
  const banksPerOwner = createRateLimiter({ limit: 30, windowMs: WINDOW_MS })
  // Verifying an account is a vendor call per keystroke burst; the client should
  // verify once per account, not once per digit.
  const payoutVerifyPerOwner = createRateLimiter({ limit: 30, windowMs: WINDOW_MS })
  // Saving an account also verifies it, so it shares that budget.
  const payoutSavePerOwner = createRateLimiter({ limit: 20, windowMs: WINDOW_MS })
  const payoutReadPerOwner = createRateLimiter({ limit: 120, windowMs: WINDOW_MS })

  app.post('/ramp/users', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(userPerOwner, `owner:${session.address}`)

    const { user, created } = await deps.ramp.ensureUser(session.address, session.network)
    return reply.status(created ? 201 : 200).send({ user })
  })

  app.get('/ramp/users/:id', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(readPerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    return { user: await deps.ramp.status(session.address, id, session.network) }
  })

  app.post('/ramp/users/:id/kyc-link', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(linkPerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    return deps.ramp.kycLink(session.address, id, session.network)
  })

  app.get('/ramp/users/:id/markets', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(marketsPerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    return { markets: await deps.ramp.markets(session.address, id, session.network) }
  })

  app.post('/ramp/users/:id/wallet', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(walletLinkPerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    const address = requiredString(body, 'address', 128)
    if (!isEd25519Address(address)) {
      throw new ValidationError('address', 'address must be a Stellar account id')
    }

    const { id } = request.params as { id: string }
    return {
      wallet: await deps.ramp.linkWallet(
        session.address,
        id,
        {
          address,
          nonce: requiredString(body, 'nonce', 128),
          signature: requiredString(body, 'signature', 256),
        },
        session.network,
      ),
    }
  })

  app.post('/ramp/quote', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(quotePerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    return deps.ramp.quote(
      session.address,
      {
        qrString: requiredString(body, 'qrString', 4096),
        amount: readAmount(body.amount),
        chainId: readChainId(body.chainId),
        settlementCurrency: readSettlementCurrency(body.settlementCurrency),
      },
      session.network,
    )
  })

  app.get('/ramp/banks', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(banksPerOwner, `owner:${session.address}`)

    const query = request.query as Record<string, unknown>
    return deps.ramp.banks(readCountry(query.country))
  })

  app.post('/ramp/payout-accounts/verify', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(payoutVerifyPerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    return deps.ramp.verifyPayoutAccount({
      country: readCountry(body.country),
      accountNumber: readAccountNumber(body.accountNumber),
      bankCode: readBankCode(body.bankCode),
    })
  })

  app.get('/ramp/payout-accounts', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(payoutReadPerOwner, `owner:${session.address}`)

    return { accounts: await deps.ramp.listPayoutAccounts(session.address) }
  })

  app.post('/ramp/payout-accounts', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(payoutSavePerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    const { account, created } = await deps.ramp.savePayoutAccount(session.address, {
      country: readCountry(body.country),
      accountNumber: readAccountNumber(body.accountNumber),
      bankCode: readBankCode(body.bankCode),
      beneficiaryName: optionalString(body, 'beneficiaryName', 120),
      isDefault: readBoolean(body.isDefault),
    })
    return reply.status(created ? 201 : 200).send({ account, created })
  })

  app.delete('/ramp/payout-accounts/:id', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(payoutSavePerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    await deps.ramp.removePayoutAccount(session.address, id)
    return reply.status(204).send()
  })

  app.post('/ramp/payout-accounts/:id/default', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(payoutSavePerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    return { account: await deps.ramp.makePayoutAccountDefault(session.address, id) }
  })

  app.post('/ramp/sell/quote', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(quotePerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    // A saved account makes the raw fields optional: named row wins, and the
    // service reads the number from the database rather than from the body.
    const payoutAccountId = optionalString(body, 'payoutAccountId', 64)
    return deps.ramp.sellQuote(
      session.address,
      {
        ...(payoutAccountId === undefined
          ? {
              country: readCountry(body.country),
              accountNumber: readAccountNumber(body.accountNumber),
              bankCode: readBankCode(body.bankCode),
            }
          : { payoutAccountId }),
        amount: readAmount(body.amount),
        chainId: readChainId(body.chainId),
        settlementCurrency: readSettlementCurrency(body.settlementCurrency),
      },
      session.network,
    )
  })

  app.post('/ramp/orders', async (request, reply) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    const idempotencyKey = requireIdempotencyKey(request.headers['idempotency-key'])
    enforceRateLimit(orderPerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    const { order, replayed } = await deps.ramp.placeOrder(
      session.address,
      { quoteId: requiredString(body, 'quoteId') },
      idempotencyKey,
      session.network,
    )
    return reply.status(replayed ? 200 : 201).send({ order })
  })

  app.post('/ramp/orders/:id/verify', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(verifyPerOwner, `owner:${session.address}`)

    const body = asObject(request.body)
    const transactionHash = requiredString(body, 'txHash', 64)
    if (!TX_HASH_PATTERN.test(transactionHash)) {
      throw new ValidationError('txHash', 'txHash must be a 64-character hex transaction hash')
    }

    const { id } = request.params as { id: string }
    return deps.ramp.verify(session.address, id, transactionHash, session.network)
  })

  app.get('/ramp/orders', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(readPerOwner, `owner:${session.address}`)

    const query = request.query as Record<string, unknown>
    return deps.ramp.list(
      session.address,
      {
        limit: readLimit(query.limit),
        cursor: readCursor(query.cursor),
        direction: readDirection(query.direction),
      },
      session.network,
    )
  })

  app.get('/ramp/orders/:id', async (request) => {
    const session = await deps.auth.authenticate(requireBearer(request.headers.authorization))
    enforceRateLimit(readPerOwner, `owner:${session.address}`)

    const { id } = request.params as { id: string }
    return { order: await deps.ramp.order(session.address, id, session.network) }
  })
}

/** `isDefault` is a flag, so strings like "true" are refused rather than coerced. */
function readBoolean(value: unknown): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'boolean') {
    throw new ValidationError('isDefault', 'isDefault must be true or false')
  }
  return value
}

/**
 * The amount is denominated in the QR's own currency — `20000` means 20,000 VND
 * for a VND QR — so it must stay a number the vendor can read, never a string we
 * silently coerce.
 */
/**
 * Gaian routes on ISO-3166-1 alpha-2, and a country it does not support fails
 * deep in the vendor call with a message about KYC rather than about the
 * country. Checking the code against the vendor's own list refuses it here.
 */
function readCountry(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ValidationError('country', 'country must be an ISO-3166-1 alpha-2 code')
  }
  const country = value.trim().toUpperCase()
  if (!ISO_3166_ALPHA_2_CODES.has(country)) {
    throw new ValidationError('country', 'country must be an ISO-3166-1 alpha-2 code')
  }
  return country
}

/** A bank BIN from the vendor's list; digits, but not assumed to be only digits. */
function readBankCode(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9]{2,20}$/.test(value.trim())) {
    throw new ValidationError('bankCode', 'bankCode must be a bank BIN from the bank list')
  }
  return value.trim()
}

/**
 * Account numbers are national formats. They are kept as the user typed them
 * (digits only) and never interpreted, because a leading zero is significant.
 */
function readAccountNumber(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9]{4,34}$/.test(value.trim())) {
    throw new ValidationError('accountNumber', 'accountNumber must be 4 to 34 digits')
  }
  return value.trim()
}

function readLimit(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined
  const limit = Number(value)
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new ValidationError('limit', 'limit must be an integer from 1 to 100')
  }
  return limit
}

function readCursor(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw new ValidationError('cursor', 'cursor must be a string')
  return value
}

function readDirection(value: unknown): 'on' | 'off' | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value !== 'on' && value !== 'off') {
    throw new ValidationError('direction', "direction must be 'on' or 'off'")
  }
  return value
}

function readAmount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new ValidationError('amount', 'amount must be a positive number in the QR currency')
  }
  return value
}

function readChainId(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new ValidationError('chainId', 'chainId must be a positive integer')
  }
  return value
}

function readSettlementCurrency(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ValidationError('settlementCurrency', 'settlementCurrency must be a non-empty string')
  }
  return value.trim().toUpperCase()
}
