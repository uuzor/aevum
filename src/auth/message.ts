import { networkLabel, type Network } from '../network.ts'

export type NoncePurpose = 'sign-in' | 'link-wallet'

export interface ChallengeMessageInput {
  domain: string
  address: string
  nonce: string
  issuedAt: Date
  expiresAt: Date
  purpose: NoncePurpose
  network: Network
}

/**
 * Human-readable and fully deterministic: the wallet shows this text, and the
 * server verifies the exact bytes it stored, so there is no format for the
 * client to guess at.
 *
 * The purpose is part of the signed text. A signature collected to sign in must
 * not be usable to attach the signer's address to a ramp user, so the two
 * challenges have to read differently in the wallet — otherwise the signature
 * means whatever the server decides afterwards.
 *
 * The network is part of it for the same reason: an address is identical on
 * testnet and mainnet, so without this line one signature would authorise a
 * session on whichever chain the server happened to be pointed at.
 */
export function buildChallengeMessage(input: ChallengeMessageInput): string {
  const opening =
    input.purpose === 'link-wallet'
      ? `${input.domain} wants to link this Stellar account to your ramp profile:`
      : `${input.domain} wants you to sign in with your Stellar account:`

  return [
    opening,
    input.address,
    `Network: ${networkLabel(input.network)}`,
    '',
    `Nonce: ${input.nonce}`,
    `Issued At: ${input.issuedAt.toISOString()}`,
    `Expires At: ${input.expiresAt.toISOString()}`,
    '',
    'Signing proves you control this account. This signature cannot move funds.',
  ].join('\n')
}

/** Second precision keeps the text stable across the round trip through timestamptz. */
export function truncateToSecond(date: Date): Date {
  return new Date(Math.floor(date.getTime() / 1000) * 1000)
}
