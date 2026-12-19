export { loadAuthConfig } from './config.ts'
export type { AuthConfig } from './config.ts'
export { AuthError } from './errors.ts'
export type { AuthErrorCode } from './errors.ts'
export { createTokenSigner } from './jwt.ts'
export type { SessionClaims, TokenSigner, TokenVerification } from './jwt.ts'
export { buildChallengeMessage, truncateToSecond } from './message.ts'
export type { NoncePurpose } from './message.ts'
export { createAuthService } from './service.ts'
export type {
  AuthService,
  AuthServiceDeps,
  AuthenticatedSession,
  NonceChallenge,
  SessionGrant,
  SignInInput,
} from './service.ts'
export { isEd25519Address, signMessage, verifySignedMessage } from './signature.ts'
