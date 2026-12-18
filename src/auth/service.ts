import { randomBytes, randomUUID } from 'node:crypto'
import type { Database } from '../db/client.ts'
import { consumeNonce, createNonce, createSession, findLiveSession, findNonce, revokeSession } from '../db/repositories/auth.ts'
import { upsertProfile } from '../db/repositories/profiles.ts'
import type { AuthConfig } from './config.ts'
import { AuthError } from './errors.ts'
import { createTokenSigner } from './jwt.ts'
import type { SessionClaims } from './jwt.ts'
import { buildChallengeMessage, truncateToSecond } from './message.ts'
import type { NoncePurpose } from './message.ts'
import { isEd25519Address, verifyCavosMessage, verifySignedMessage } from './signature.ts'
import { isAuthorizedSigner } from '../stellar/signers.ts'

export interface AuthServiceDeps {
  db: Database
  config: AuthConfig
}

export interface NonceChallenge {
  address: string
  domain: string
  nonce: string
  issuedAt: Date
  expiresAt: Date
  /** The exact text to sign; the server verifies these same bytes. */
  message: string
}

export interface SessionGrant {
  token: string
  address: string
  sessionId: string
  expiresAt: Date
}

export interface AuthenticatedSession {
  address: string
  sessionId: string
  expiresAt: Date
}

export type SignInInput = ControlProof

/**
 * How the signature was produced. SEP-53 is the default because it is what any
 * classic wallet gives you; `cavos` is an embedded wallet signing with its own
 * prefix and its control key.
 */
export type ProofScheme = 'sep53' | 'cavos'

export interface ControlProof {
  address: string
  nonce: string
  signature: string
  /** The key that signed, when it is not the account address itself. */
  signer?: string
  scheme?: ProofScheme
}

export interface AuthService {
  issueNonce(address: string, purpose?: NoncePurpose): Promise<NonceChallenge>
  /**
   * Verifies that the caller holds the key for `address`, without granting a
   * session. Used where an address has to be proven before it is trusted with
   * anything — linking a ramp wallet, for instance.
   */
  proveControl(input: ControlProof, purpose: NoncePurpose): Promise<{ address: string }>
  verifySignIn(input: SignInInput): Promise<SessionGrant>
  refresh(token: string): Promise<SessionGrant>
  logout(token: string): Promise<void>
  authenticate(token: string): Promise<AuthenticatedSession>
}

export function createAuthService(deps: AuthServiceDeps): AuthService {
  const { db, config } = deps
  const tokens = createTokenSigner(config)

  const tokenExpiry = (): Date => new Date(Date.now() + config.tokenTtlSeconds * 1000)

  async function requireLiveSession(claims: SessionClaims): Promise<AuthenticatedSession> {
    const session = await findLiveSession(db, claims.sessionId)
    if (session === null) throw new AuthError('SESSION_NOT_LIVE', 'session expired or revoked')
    if (session.address !== claims.address) {
      throw new AuthError('TOKEN_INVALID', 'token does not match the session it names')
    }
    return { address: session.address, sessionId: session.id, expiresAt: session.expires_at }
  }

  /**
   * Checks a proof against the challenge text.
   *
   * A `cavos` proof is only half a proof on its own: the signature proves the
   * signer holds a key, and `isAuthorizedSigner` proves that key acts for the
   * claimed address. Without the second half, anyone could sign with their own
   * key and claim an address they do not control.
   */
  async function verifyProof(input: ControlProof, message: string): Promise<boolean> {
    if (input.scheme === 'cavos') {
      const signer = input.signer ?? input.address
      if (!isEd25519Address(signer)) return false
      if (!verifyCavosMessage(signer, message, input.signature)) return false
      return isAuthorizedSigner(input.address, signer)
    }

    // SEP-53 signs with the account key itself; a different signer is not a
    // variant of that, it is a different claim.
    if (input.signer !== undefined && input.signer !== input.address) return false
    return verifySignedMessage(input.address, message, input.signature)
  }

  /**
   * One nonce, one purpose, one use. A nonce issued to sign in is refused here
   * when the caller presents it to link a wallet, so a signature the user gave
   * for one intent can never be spent on another.
   */
  async function consumeProof(input: ControlProof, purpose: NoncePurpose): Promise<void> {
    const nonce = await findNonce(db, { address: input.address, nonce: input.nonce })
    // A nonce for another purpose is reported as unknown rather than as a
    // mismatch: telling a caller "this nonce exists but not for that" leaks more
    // than it helps.
    if (nonce === null || nonce.purpose !== purpose) {
      throw new AuthError('NONCE_NOT_FOUND', 'unknown nonce')
    }
    if (!nonce.is_live) throw new AuthError('NONCE_EXPIRED', 'nonce has expired')
    if (!(await verifyProof(input, nonce.message))) {
      throw new AuthError('INVALID_SIGNATURE', 'signature does not match the challenge')
    }

    // Consumed only after the signature checks out. Burning nonces on a failed
    // attempt would let anyone lock a user out by requesting one for them.
    const consumed = await consumeNonce(db, { address: input.address, nonce: input.nonce })
    if (consumed === null) throw new AuthError('NONCE_NOT_FOUND', 'nonce was already used')
  }

  return {
    async issueNonce(address: string, purpose: NoncePurpose = 'sign-in'): Promise<NonceChallenge> {
      assertAddress(address)

      const issuedAt = truncateToSecond(new Date())
      const expiresAt = new Date(issuedAt.getTime() + config.nonceTtlSeconds * 1000)
      const nonce = randomBytes(24).toString('base64url')
      const message = buildChallengeMessage({
        domain: config.domain,
        address,
        nonce,
        issuedAt,
        expiresAt,
        purpose,
      })

      await createNonce(db, { address, nonce, expiresAt, message, purpose })
      return { address, domain: config.domain, nonce, issuedAt, expiresAt, message }
    },

    async proveControl(input: ControlProof, purpose: NoncePurpose): Promise<{ address: string }> {
      assertAddress(input.address)
      await consumeProof(input, purpose)
      return { address: input.address }
    },

    async verifySignIn(input: SignInInput): Promise<SessionGrant> {
      assertAddress(input.address)
      await consumeProof(input, 'sign-in')

      await upsertProfile(db, input.address)

      const sessionId = randomUUID()
      await createSession(db, {
        id: sessionId,
        address: input.address,
        expiresAt: new Date(Date.now() + config.sessionTtlSeconds * 1000),
      })

      return {
        token: await tokens.sign({ address: input.address, sessionId }),
        address: input.address,
        sessionId,
        expiresAt: tokenExpiry(),
      }
    },

    async authenticate(token: string): Promise<AuthenticatedSession> {
      const result = await tokens.verify(token)
      if (!result.valid) {
        throw new AuthError(
          result.reason === 'expired' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID',
          'invalid or expired token',
        )
      }
      return requireLiveSession(result.claims)
    },

    async refresh(token: string): Promise<SessionGrant> {
      // An expired token is still proof of possession, and the session row is
      // what actually grants access. Rejecting expired tokens here would make a
      // 15-minute TTL equivalent to logging everyone out every 15 minutes.
      const result = await tokens.verify(token, { allowExpired: true })
      if (!result.valid) throw new AuthError('TOKEN_INVALID', 'invalid token')

      const session = await requireLiveSession(result.claims)
      return {
        token: await tokens.sign({ address: session.address, sessionId: session.sessionId }),
        address: session.address,
        sessionId: session.sessionId,
        expiresAt: tokenExpiry(),
      }
    },

    async logout(token: string): Promise<void> {
      // Accept an expired token so a stale client can still end its session.
      const result = await tokens.verify(token, { allowExpired: true })
      if (!result.valid) throw new AuthError('TOKEN_INVALID', 'invalid token')
      await revokeSession(db, result.claims.sessionId)
    },
  }
}

function assertAddress(address: string): void {
  if (!isEd25519Address(address)) {
    throw new AuthError('INVALID_ADDRESS', 'address must be a valid ed25519 Stellar public key')
  }
}
