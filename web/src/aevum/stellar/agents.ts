/**
 * Provisioning accounts the user controls — the agent wallets, and the settings
 * that govern them.
 *
 * A brand new Stellar account cannot exist without XLM for its reserve, which is
 * why agents are either funded or sponsored. Sponsorship is the interesting
 * one: the user's treasury pays the reserve, so an agent can hold and spend
 * USDC without ever holding XLM.
 */
import { Operation, type xdr } from '@stellar/stellar-sdk'
import { toDecimalString } from '../money'
import { assertAmount, assemble, type BuildContext } from './build'

/** A plain new account, funded from the signer's XLM. */
/** The operation on its own, for callers putting several in one transaction. */
export function createAccountOperation(input: {
  destination: string
  startingBalance: bigint
}): xdr.Operation {
  assertAmount(input.startingBalance, 'startingBalance')
  return Operation.createAccount({
    destination: input.destination,
    startingBalance: toDecimalString(input.startingBalance),
  }) as xdr.Operation
}

export function buildCreateAccount(
  input: BuildContext & { destination: string; startingBalance: bigint },
): string {
  return assemble(input, [createAccountOperation(input)])
}

/**
 * Creates an account whose reserve is paid by the signer, not by itself.
 *
 * All three operations must be in one transaction: the sponsorship sandwich
 * (`begin … end`) is what lets `createAccount` start at a zero balance, because
 * the new account's reserve is someone else's liability for the duration.
 */
export function buildSponsoredAccount(input: BuildContext & { destination: string }): string {
  // The sandwich only closes if the sponsored account is the source of the end op.
  const end = Operation.endSponsoringFutureReserves({ source: input.destination })

  return assemble(input, [
    Operation.beginSponsoringFutureReserves({ sponsoredId: input.destination }),
    Operation.createAccount({ destination: input.destination, startingBalance: '0' }),
    end,
  ] as xdr.Operation[])
}

export interface SetOptionsInput extends BuildContext {
  homeDomain?: string
  masterWeight?: number
  thresholds?: { low: number; medium: number; high: number }
  /** Adds a signer; `weight` 0 removes it. */
  signer?: { publicKey: string; weight: number }
}

/** Account settings: the domain stamped on payments, signing weights, signers. */
export function buildSetOptions(input: SetOptionsInput): string {
  return assemble(input, [
    Operation.setOptions({
      ...(input.homeDomain === undefined ? {} : { homeDomain: input.homeDomain }),
      ...(input.masterWeight === undefined ? {} : { masterWeight: input.masterWeight }),
      ...(input.thresholds === undefined
        ? {}
        : {
            lowThreshold: input.thresholds.low,
            medThreshold: input.thresholds.medium,
            highThreshold: input.thresholds.high,
          }),
      ...(input.signer === undefined
        ? {}
        : { signer: { ed25519PublicKey: input.signer.publicKey, weight: input.signer.weight } }),
    }),
  ] as xdr.Operation[])
}

