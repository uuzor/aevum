/**
 * The vault, as the app sees it: reads over simulation, writes signed by a wallet.
 *
 * The one non-obvious thing here is authorisation. A deposit needs
 * `from.require_auth()`, which normally means a `SorobanAuthorizationEntry`
 * signed with the user's key — and Cavos exposes `signTransaction` only, no
 * auth-entry signing. So the entries simulation returns for the *transaction
 * source* are rewritten to `sourceAccount` credentials, which are covered by the
 * envelope signature the wallet already produces. Same guarantee, one signature,
 * no new wallet capability.
 *
 * Config is passed in rather than read from env: this module has to be runnable
 * from a Node script with no Next.js around it.
 */
import {
  Address,
  Operation,
  TransactionBuilder,
  SorobanDataBuilder,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Account,
} from '@stellar/stellar-sdk'
import type { WalletAdapter } from './wallet'

export interface VaultConfig {
  rpcUrl: string
  networkPassphrase: string
  /** The vault contract, `C…`. */
  vault: string
}

export interface VaultSnapshot {
  /** Underlying the vault is responsible for, idle plus everything in venues. */
  totalAssets: bigint
  totalShares: bigint
  /** Underlying per share, 12dp. 1e12 while the vault holds nothing. */
  pricePerShare: bigint
  /** The SAC the vault takes deposits in. */
  token: string
  /** Venue contracts the policy allows. */
  venues: string[]
}

export interface VaultPosition {
  shares: bigint
  /** What those shares are worth right now, from `price_per_share`. */
  assets: bigint
}

export interface VaultRead extends VaultSnapshot {
  position: VaultPosition | null
}

export interface VaultWriteResult {
  hash: string
  /** Shares minted, for a deposit. */
  shares: bigint
}

export interface VaultWithdrawResult {
  hash: string
  /** Underlying paid out. */
  assets: bigint
}

const PRICE_SCALE = 10n ** 12n

/** Shares are not stroops; they are valued at `price_per_share`, so divide last. */
export function sharesToAssets(shares: bigint, pricePerShare: bigint): bigint {
  return (shares * pricePerShare) / PRICE_SCALE
}

export function assetsToShares(assets: bigint, pricePerShare: bigint): bigint {
  return pricePerShare === 0n ? 0n : (assets * PRICE_SCALE) / pricePerShare
}

function server(config: VaultConfig): rpc.Server {
  return new rpc.Server(config.rpcUrl, { allowHttp: config.rpcUrl.startsWith('http://') })
}

/**
 * Built once and used twice: the draft carries it, and the assembled operation
 * has to carry the very same function so the auth tree still matches.
 */
function hostFunction(contract: string, fn: string, args: xdr.ScVal[]): xdr.HostFunction {
  return xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: Address.fromString(contract).toScAddress(),
      functionName: fn,
      args,
    }),
  )
}

function invoke(contract: string, fn: string, args: xdr.ScVal[]): xdr.Operation {
  // The SDK's `Operation` wrapper and the raw XDR operation are not the same
  // type here; `TransactionBuilder` wants the raw one.
  return Operation.invokeHostFunction({ func: hostFunction(contract, fn, args) }) as unknown as xdr.Operation
}

/**
 * Reads go through simulation, which needs a source account that exists. The
 * caller supplies one so this never depends on a wallet being connected.
 */
async function read<T>(
  config: VaultConfig,
  source: string,
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  decode: (value: ReturnType<typeof scValToNative>) => T,
): Promise<T> {
  const api = server(config)
  const account = (await api.getAccount(source)) as unknown as Account
  const tx = new TransactionBuilder(account, {
    fee: '1000000',
    networkPassphrase: config.networkPassphrase,
  })
    .addOperation(invoke(contract, fn, args))
    .setTimeout(30)
    .build()

  const simulation = await api.simulateTransaction(tx)
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`${fn} could not be read: ${String(simulation.error).replace(/\s+/g, ' ').slice(0, 200)}`)
  }
  return decode(scValToNative(simulation.result!.retval))
}

const asInt = (value: ReturnType<typeof scValToNative>): bigint => BigInt(value as bigint | number | string)

/** Everything the Earn screen shows, in one round of reads. */
export async function readVault(
  config: VaultConfig,
  options: { source: string; user?: string | null },
): Promise<VaultRead> {
  const [totalAssets, totalShares, pricePerShare, token, policy] = await Promise.all([
    read(config, options.source, config.vault, 'total_assets', [], asInt),
    read(config, options.source, config.vault, 'total_shares', [], asInt),
    read(config, options.source, config.vault, 'price_per_share', [], asInt),
    read(config, options.source, config.vault, 'token', [], (value) => String(value)),
    read(config, options.source, config.vault, 'policy', [], (value) => value as unknown as { venues: string[] }),
  ])

  let position: VaultPosition | null = null
  if (options.user !== undefined && options.user !== null) {
    const shares = await read(config, options.source, config.vault, 'shares_of', [
      nativeToScVal(options.user, { type: 'address' }),
    ], asInt)
    position = { shares, assets: sharesToAssets(shares, pricePerShare) }
  }

  return {
    totalAssets,
    totalShares,
    pricePerShare,
    token,
    venues: (policy?.venues ?? []).map((venue) => String(venue)),
    position,
  }
}

/**
 * A venue's own annual supply rate, 7dp, read from the adapter that fronts it.
 * A venue that cannot answer is not a reason to fail the whole screen.
 */
export async function readVenueApr(config: VaultConfig, source: string, venue: string): Promise<bigint | null> {
  try {
    return await read(config, source, venue, 'supply_apr', [], asInt)
  } catch {
    return null
  }
}

/**
 * Rewrites the auth entries that belong to the transaction source into
 * source-account credentials, which the envelope signature covers. Anything
 * else is left alone: a second signer would still have to sign for itself.
 */
function toSourceAccountAuth(
  entries: xdr.SorobanAuthorizationEntry[],
  source: string,
): xdr.SorobanAuthorizationEntry[] {
  return entries.map((entry) => {
    const info = inspectAuthEntry(entry)
    if (info.credentialType !== 'address' || info.address !== source) return entry
    return new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: info.invocation,
    })
  })
}

interface SubmitInput {
  config: VaultConfig
  source: string
  wallet: WalletAdapter
  function: string
  args: xdr.ScVal[]
}

/**
 * Build, simulate, authorise, sign, submit — the whole Soroban write path.
 *
 * Simulation has to happen before signing because it is what produces the
 * footprint, the resource fee and the invocation tree that authorisation is
 * expressed against. Nothing here is guessed.
 */
async function submitCall(input: SubmitInput): Promise<{ hash: string; value: ReturnType<typeof scValToNative> }> {
  const api = server(input.config)
  const account = (await api.getAccount(input.source)) as unknown as Account
  const func = hostFunction(input.config.vault, input.function, input.args)
  const operation = Operation.invokeHostFunction({ source: input.source, func })

  const draft = new TransactionBuilder(account, {
    fee: '1000000',
    networkPassphrase: input.config.networkPassphrase,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build()

  const simulation = await api.simulateTransaction(draft)
  if (rpc.Api.isSimulationError(simulation)) {
    throw new Error(`${input.function} would fail: ${String(simulation.error).replace(/\s+/g, ' ').slice(0, 200)}`)
  }

  const required = simulation.result?.auth ?? []
  const needsRewrite = required.some((entry) => {
    const info = inspectAuthEntry(entry)
    return info.credentialType !== 'sourceAccount' && info.address === input.source
  })

  // A simulation that reports 1.86M instructions for this vault's `withdraw`
  // still runs out of fuel on chain, so the limits it reports are not a ceiling
  // — the withdraw path costs more than it says. A margin on both the limits
  // and the fee that covers them is cheaper than a failed signature. Unused
  // headroom is not spent: the fee is a cap, not a charge.
  const simulated = simulation.transactionData.build().resources
  const withMargin = (value: number) => Math.ceil((value * 3) / 2)
  const margin = new SorobanDataBuilder(simulation.transactionData.build())
    .setResources(
      withMargin(simulated.instructions),
      withMargin(simulated.diskReadBytes),
      withMargin(simulated.writeBytes),
    )
    .setResourceFee((BigInt(simulation.minResourceFee) * 3n) / 2n)
    .build()

  let assembled
  if (needsRewrite) {
    assembled = rpc
        .assembleTransaction(draft, simulation)
        .clearOperations()
        .addOperation(
          Operation.invokeHostFunction({
            source: input.source,
            func,
            auth: toSourceAccountAuth(required, input.source),
          }),
        )
        // `clearOperations()` also drops the Soroban footprint, and a
        // transaction without one traps the moment the contract touches storage.
        .setSorobanData(margin)
        .build()
  } else {
    const prepared = await api.prepareTransaction(draft)
    assembled = TransactionBuilder.cloneFrom(prepared, {
      fee: String(BigInt(prepared.fee) + BigInt(simulation.minResourceFee) / 2n),
      sorobanData: margin,
    }).build()
  }

  const signed = await input.wallet.signTransaction(assembled.toEnvelope().toXDR('base64'))
  const envelope = TransactionBuilder.fromXDR(signed, input.config.networkPassphrase)
  const sent = await api.sendTransaction(envelope)

  if (sent.status === 'ERROR') {
    throw new Error(`${input.function} was rejected: ${JSON.stringify(sent.errorResult).slice(0, 200)}`)
  }

  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000))
    const result = await api.getTransaction(sent.hash)
    if (result.status === 'NOT_FOUND') continue
    if (result.status !== 'SUCCESS') {
      throw new Error(`${input.function} failed on chain (${result.status}) in ${sent.hash} — nothing moved`)
    }
    return {
      hash: sent.hash,
      value: result.returnValue === undefined ? undefined : scValToNative(result.returnValue),
    }
  }
  throw new Error(`${input.function} was submitted as ${sent.hash} but never confirmed`)
}

/** Pulls `amount` of the vault's token from `from` and mints shares. */
export async function depositToVault(
  config: VaultConfig,
  input: { from: string; amount: bigint; wallet: WalletAdapter },
): Promise<VaultWriteResult> {
  if (input.amount <= 0n) throw new Error('deposit must be greater than zero')
  const result = await submitCall({
    config,
    source: input.from,
    wallet: input.wallet,
    function: 'deposit',
    args: [
      nativeToScVal(input.from, { type: 'address' }),
      nativeToScVal(input.amount, { type: 'i128' }),
    ],
  })
  return { hash: result.hash, shares: asInt(result.value) }
}

/** Burns `shares` and pays the underlying to `to`. */
export async function withdrawFromVault(
  config: VaultConfig,
  input: { from: string; to: string; shares: bigint; wallet: WalletAdapter },
): Promise<VaultWithdrawResult> {
  if (input.shares <= 0n) throw new Error('withdrawal must be greater than zero')
  const result = await submitCall({
    config,
    source: input.from,
    wallet: input.wallet,
    function: 'withdraw',
    args: [
      nativeToScVal(input.from, { type: 'address' }),
      nativeToScVal(input.to, { type: 'address' }),
      nativeToScVal(input.shares, { type: 'i128' }),
    ],
  })
  return { hash: result.hash, assets: asInt(result.value) }
}
