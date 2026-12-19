/**
 * Sign-in is proof of control: ask for a nonce, sign the message it returns,
 * hand the signature back, receive a bearer token.
 *
 * Nothing is stored until the API has verified the signature, so a rejected
 * signature leaves no half-session behind.
 */
import { api } from '../api'
import { sessionStore, type Session } from '../session'
import type { WalletAdapter } from './wallet'

export async function signIn(wallet: WalletAdapter): Promise<Session> {
  const { address } = await wallet.connect()
  const challenge = await api.auth.nonce(address, 'sign-in')
  const signed = await wallet.signMessage(challenge.message)
  const grant = await api.auth.verify({
    address,
    nonce: challenge.nonce,
    signature: signed.signature,
    scheme: signed.scheme,
    ...(signed.publicKey === address ? {} : { signer: signed.publicKey }),
  })
  return sessionStore.set(grant)
}

/** Replaces an expired token without asking the wallet to sign again. */
export async function refreshSession(): Promise<Session | null> {
  const current = sessionStore.get()
  if (current === null) return null
  const grant = await api.auth.refresh(current.token)
  return sessionStore.set(grant)
}

export async function signOut(): Promise<void> {
  const current = sessionStore.get()
  try {
    if (current !== null) await api.auth.logout()
  } finally {
    // Local state goes regardless: a failed logout must not strand the user signed in.
    sessionStore.clear()
  }
}
