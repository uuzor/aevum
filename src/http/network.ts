import type { FastifyRequest } from 'fastify'
import { NETWORK_HEADER, parseNetwork, type Network } from '../network.ts'
import { ValidationError } from './errors.ts'

/**
 * The network a request is about, from `x-aevum-network`.
 *
 * Absent means testnet: every client that predates this header only ever spoke
 * to testnet, so refusing would break them for no safety gain. A value we do not
 * recognise is refused rather than defaulted — a typo must not silently move
 * someone's money to another chain.
 */
export function requestNetwork(request: FastifyRequest): Network {
  const raw = request.headers[NETWORK_HEADER]
  const value = Array.isArray(raw) ? raw[0] : raw
  const network = parseNetwork(value)
  if (network === null) {
    throw new ValidationError(NETWORK_HEADER, "network must be 'testnet' or 'mainnet'")
  }
  return network
}
