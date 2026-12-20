/**
 * The venues, and how to read a rate out of each one.
 *
 * Every entry here was opened on chain before it was written down. That matters
 * more than it sounds: of the names that get called "yield on Stellar", half are
 * not there. DeFindex's strategy contracts answer nothing on either network, the
 * Curve pool id that circulates in research notes fails its strkey checksum, and
 * the testnet Blend pool has a config but no reserves. A venue list built from
 * blog posts would have every one of those wrong.
 *
 * Reads only. Nothing here signs or submits.
 */
import { Address, Contract, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative } from '@stellar/stellar-sdk'

import { borrowApr, supplyApr, totals, utilisation, type ReserveConfig, type ReserveData } from './rate'
import type { VenueNetwork, VenueQuote, VenueSpec } from './types'

export const RPC_URL: Record<VenueNetwork, string> = {
  mainnet: 'https://soroban-rpc.mainnet.stellar.gateway.fm',
  testnet: 'https://soroban-testnet.stellar.org',
}

const PASSPHRASE: Record<VenueNetwork, string> = {
  mainnet: Networks.PUBLIC,
  testnet: Networks.TESTNET,
}

/**
 * Simulation needs a source account that exists, and quoting must not require a
 * wallet. These are public accounts used only as a read cursor; nothing is
 * signed with them.
 */
export const READ_SOURCE: Record<VenueNetwork, string> = {
  mainnet: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  testnet: 'GCZLMO2DTPON5DZR54BB5IXNXLOAAJCYW6PRK3KOOKDZBSL6OFM2SLCL',
}

const USDC: Record<VenueNetwork, string> = {
  mainnet: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75',
  testnet: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
}

/**
 * Audits are per protocol, so every pool of a protocol carries the same list.
 * Sourced from the Lumen Loop ecosystem export, which takes audit records from
 * Soroban Security; each entry links the report so it can be read, not trusted.
 */
const BLEND_AUDITS = [
  { auditor: 'certora', date: '2025-01-14', url: 'https://sorobansecurity.com/report/10' },
  { auditor: 'OtterSec', date: '2024-02-28', url: 'https://sorobansecurity.com/report/1' },
  { auditor: 'certora', date: '2023-12-31', url: 'https://sorobansecurity.com/report/9' },
]

export const VENUES: VenueSpec[] = [
  {
    id: 'blend-fixed',
    label: 'Blend · Fixed pool',
    protocol: 'Blend v2.1',
    network: 'mainnet',
    kind: 'lending',
    contract: 'CAJJZSGMMM3PD7N33TAPHGBUGTB43OC73HVIK2L2G6BNGGGYOSSYBXBD',
    asset: USDC.mainnet,
    source: 'get_reserve(USDC) + get_config().bstop_rate',
    audits: BLEND_AUDITS,
    projectStatus: 'operating',
  },
  {
    id: 'blend-etherfuse',
    label: 'Blend · Etherfuse pool',
    protocol: 'Blend v2.1',
    network: 'mainnet',
    kind: 'lending',
    contract: 'CDMAVJPFXPADND3YRL4BSM3AKZWCTFMX27GLLXCML3PD62HEQS5FPVAI',
    asset: USDC.mainnet,
    source: 'get_reserve(USDC) + get_config().bstop_rate',
    audits: BLEND_AUDITS,
    projectStatus: 'operating',
  },
  {
    // The only Stellar USDC venue paying a real rate at the time of writing
    // (~3.0% APY at 66% utilisation). Admin is the YieldBlox DAO contract, so
    // the pool is governed by a vote rather than by a single key — and the
    // index records no audit and no stated status for it. Both belong on screen
    // next to the rate, which is why they are here.
    id: 'blend-yieldblox',
    label: 'YieldBlox · USDC/EURC pool',
    protocol: 'Blend v2 (YieldBlox DAO)',
    network: 'mainnet',
    kind: 'lending',
    contract: 'CCCCIQSDILITHMM7PBSLVDT5MISSY7R26MNZXCX4H7J5JQ5FPIYOGYFS',
    asset: USDC.mainnet,
    source: 'get_reserve(USDC) + get_config().bstop_rate',
    audits: [],
    projectStatus: 'unknown',
  },
  {
    id: 'precept-usdc',
    label: 'Precept · XLM/USDC',
    protocol: 'Precept (Templar, Blend fork)',
    network: 'mainnet',
    kind: 'lending',
    contract: 'CDOU4OEOBWACSNAH7T72IAR4JXJDNS4ZFVHT7TWILVKVBOR3DZT3VSK2',
    asset: USDC.mainnet,
    source: 'get_reserve(USDC) + get_config().bstop_rate',
    audits: [],
  },
  {
    id: 'defindex-blend-usdc',
    label: 'DeFindex · Blend USDC vault',
    protocol: 'DeFindex',
    network: 'mainnet',
    kind: 'vault',
    contract: 'CDB2WMKQQNVZMEBY7Q7GZ5C7E7IAFSNMZ7GGVD6WKTCEWK7XOIAVZSAP',
    asset: USDC.mainnet,
    source: 'get_assets() — answers nothing, the vault is not initialised',
    audits: [
      { auditor: 'Runtime Verification', date: '2026-07-03', url: 'https://sorobansecurity.com/report/100' },
      { auditor: 'OtterSec', date: '2025-03-17', url: 'https://sorobansecurity.com/report/43' },
    ],
    projectStatus: 'operating',
  },
  {
    id: 'blend-testnet',
    label: 'Blend · TestnetV2',
    protocol: 'Blend v2.1',
    network: 'testnet',
    kind: 'lending',
    contract: 'CCEBVDYM32YNYCVNRXQKDFFPISJJCV557CDZEIRBEE4NCV4KHPQ44HGF',
    asset: USDC.testnet,
    source: 'get_reserve(USDC) + get_config().bstop_rate',
    audits: BLEND_AUDITS,
    projectStatus: 'operating',
  },
]

export interface ReadOptions {
  /** Override the RPC, for a proxy or a local node. */
  rpcUrl?: string
  /** Override the read cursor account. */
  source?: string
  timeoutMs?: number
}

type ReadResult = { value: unknown } | { error: string }

const servers = new Map<string, rpc.Server>()
function serverFor(url: string): rpc.Server {
  const existing = servers.get(url)
  if (existing) return existing
  const created = new rpc.Server(url)
  servers.set(url, created)
  return created
}

async function read(
  network: VenueNetwork,
  contract: string,
  fn: string,
  args: ReturnType<typeof nativeToScVal>[],
  options: ReadOptions,
): Promise<ReadResult> {
  const server = serverFor(options.rpcUrl ?? RPC_URL[network])
  const source = options.source ?? READ_SOURCE[network]
  try {
    const account = await server.getAccount(source)
    const tx = new TransactionBuilder(account, {
      fee: '1000000',
      networkPassphrase: PASSPHRASE[network],
    })
      .addOperation(new Contract(contract).call(fn, ...args))
      .setTimeout(60)
      .build()
    const simulated = await server.simulateTransaction(tx)
    if (rpc.Api.isSimulationError(simulated)) {
      // The venue's own words, trimmed: `Error(WasmVm, MissingValue)` is the
      // signature of a contract that was deployed and never initialised.
      return { error: String(simulated.error).replace(/\s+/g, ' ').slice(0, 160) }
    }
    const retval = simulated.result?.retval
    return { value: retval === undefined ? undefined : scValToNative(retval) }
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message.slice(0, 160) : 'read failed' }
  }
}

interface RawReserve {
  config: {
    util: number | bigint
    r_base: number | bigint
    r_one: number | bigint
    r_two: number | bigint
    r_three: number | bigint
  }
  data: {
    b_supply: number | bigint
    b_rate: number | bigint
    d_supply: number | bigint
    d_rate: number | bigint
    ir_mod: number | bigint
  }
}

const toBig = (value: number | bigint | undefined): bigint =>
  value === undefined ? 0n : BigInt(value)

/** A lending venue: one `get_reserve` for the curve, one `get_config` for the cut. */
async function quoteLending(spec: VenueSpec, options: ReadOptions): Promise<VenueQuote> {
  const readAt = Date.now()
  const base: VenueQuote = {
    venue: spec,
    available: false,
    supplyApr: 0n,
    borrowApr: 0n,
    apy: 0,
    utilisation: 0n,
    supplied: 0n,
    borrowed: 0n,
    backstopRate: 0n,
    readAt,
  }

  const asset = nativeToScVal(new Address(spec.asset), { type: 'address' })
  const [reserve, config] = await Promise.all([
    read(spec.network, spec.contract, 'get_reserve', [asset], options),
    read(spec.network, spec.contract, 'get_config', [], options),
  ])

  if ('error' in reserve) {
    return { ...base, unavailableReason: `get_reserve: ${reserve.error}` }
  }
  if (reserve.value === undefined || reserve.value === null) {
    return { ...base, unavailableReason: 'get_reserve: no reserve for this asset' }
  }

  const raw = reserve.value as RawReserve
  const curve: ReserveConfig = {
    targetUtil: toBig(raw.config.util),
    rBase: toBig(raw.config.r_base),
    rOne: toBig(raw.config.r_one),
    rTwo: toBig(raw.config.r_two),
    rThree: toBig(raw.config.r_three),
  }
  const data: ReserveData = {
    bSupply: toBig(raw.data.b_supply),
    bRate: toBig(raw.data.b_rate),
    dSupply: toBig(raw.data.d_supply),
    dRate: toBig(raw.data.d_rate),
    irMod: toBig(raw.data.ir_mod),
  }
  const backstopRate =
    'error' in config
      ? 0n
      : toBig((config.value as { bstop_rate?: number | bigint } | undefined)?.bstop_rate)

  const amounts = totals(data)
  const apr = supplyApr(curve, data, backstopRate)

  return {
    ...base,
    available: true,
    supplyApr: apr,
    borrowApr: borrowApr(curve, data),
    apy: Math.expm1(Number(apr) / 1e7),
    utilisation: utilisation(data),
    supplied: amounts.supplied,
    borrowed: amounts.borrowed,
    backstopRate,
  }
}

/** A vault wraps other venues; without an initialised vault there is no rate. */
async function quoteVault(spec: VenueSpec, options: ReadOptions): Promise<VenueQuote> {
  const result = await read(spec.network, spec.contract, 'get_assets', [], options)
  return {
    venue: spec,
    available: false,
    unavailableReason:
      'error' in result ? `get_assets: ${result.error}` : 'vault answered but has no quote path yet',
    supplyApr: 0n,
    borrowApr: 0n,
    apy: 0,
    utilisation: 0n,
    supplied: 0n,
    borrowed: 0n,
    backstopRate: 0n,
    readAt: Date.now(),
  }
}

export async function quoteVenue(spec: VenueSpec, options: ReadOptions = {}): Promise<VenueQuote> {
  return spec.kind === 'lending' ? quoteLending(spec, options) : quoteVault(spec, options)
}

export async function quoteAll(
  venues: VenueSpec[] = VENUES,
  options: ReadOptions = {},
): Promise<VenueQuote[]> {
  return Promise.all(venues.map((venue) => quoteVenue(venue, options)))
}

export function venuesOn(network: VenueNetwork): VenueSpec[] {
  return VENUES.filter((venue) => venue.network === network)
}
