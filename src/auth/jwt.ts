import { SignJWT, errors as joseErrors, jwtVerify } from 'jose'
import type { Network } from '../network.ts'
import type { AuthConfig } from './config.ts'

export interface SessionClaims {
  address: string
  sessionId: string
  network: Network
}

export type TokenVerification =
  | { valid: true; claims: SessionClaims }
  | { valid: false; reason: 'expired' | 'invalid' }

export interface TokenSigner {
  sign(claims: SessionClaims, ttlSeconds?: number): Promise<string>
  verify(token: string, options?: { allowExpired?: boolean }): Promise<TokenVerification>
}

export function createTokenSigner(
  config: Pick<AuthConfig, 'jwtSecret' | 'issuer' | 'tokenTtlSeconds'>,
): TokenSigner {
  const key = new TextEncoder().encode(config.jwtSecret)

  return {
    async sign(claims, ttlSeconds = config.tokenTtlSeconds) {
      return new SignJWT({ sid: claims.sessionId, net: claims.network })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject(claims.address)
        .setIssuer(config.issuer)
        .setIssuedAt()
        .setExpirationTime(Math.floor(Date.now() / 1000) + ttlSeconds)
        .sign(key)
    },

    async verify(token, options = {}) {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ['HS256'],
          issuer: config.issuer,
        })
        const claims = toClaims(payload)
        return claims === null ? { valid: false, reason: 'invalid' } : { valid: true, claims }
      } catch (error) {
        if (options.allowExpired === true && error instanceof joseErrors.JWTExpired) {
          // Signature and issuer already checked; only the clock rejected it.
          const claims = toClaims((error as { payload?: unknown }).payload)
          if (claims !== null) return { valid: true, claims }
        }
        return {
          valid: false,
          reason: error instanceof joseErrors.JWTExpired ? 'expired' : 'invalid',
        }
      }
    },
  }
}

function toClaims(payload: unknown): SessionClaims | null {
  if (typeof payload !== 'object' || payload === null) return null
  const record = payload as Record<string, unknown>
  const address = record.sub
  const sessionId = record.sid
  const network = record.net
  if (typeof address !== 'string' || address === '') return null
  if (typeof sessionId !== 'string' || sessionId === '') return null
  if (network !== 'testnet' && network !== 'mainnet') return null
  return { address, sessionId, network }
}
