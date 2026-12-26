/**
 * Cards for agents.
 *
 * A card is a smart account the user owns with a passkey. An agent is a context
 * rule on that account: one Ed25519 key, one asset, one spending limit, all
 * enforced by the contract. This service records what was issued and reads back
 * what the chain says; it cannot raise a limit, and holding the agent's key buys
 * nothing beyond what the rule already allows.
 */
import { Address, Keypair, Operation, TransactionBuilder, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk'

import type { Database } from '../db/client.ts'
import {
  findAgent,
  findAgentByKeyHash,
  findCard,
  findChargeByKey,
  finishCharge,
  insertAgent,
  insertCard,
  insertCharge,
  listAgents,
  listCards,
  listCharges,
  markAgentRule,
  markCardDeployed,
  setAgentState,
  setCardState,
  settledSince,
} from '../db/repositories/cards.ts'
import type { AgentCardRow, CardAgentRow, CardChargeRow } from '../db/types.ts'
import { seal, unseal } from './seal.ts'
import {
  LEDGERS_PER_DAY,
  assetContractOf,
  balanceOf,
  readLimit,
  readRule,
  spendFromCard,
  type CardChain,
} from './chain.ts'
import { CardError, isCardError } from './errors.ts'
import {
  fromStroops,
  hashAgentKey,
  isAccountAddress,
  isAgentSecret,
  mintAgentKey,
  normalizeAmount,
  normalizeMemo,
  stroopsOrZero,
  toStroops,
  trimTrailingZeros,
} from './values.ts'

export interface CardAsset {
  code: string
  issuer: string | null
}

export interface AgentView {
  id: string
  label: string
  address: string
  ruleId: number | null
  state: CardAgentRow['state']
  limit: string
  periodLedgers: number
  spent: string
  /** What the account says, not what we recorded. Null when it cannot be read. */
  onChain: { rulePresent: boolean; limit: string | null } | null
  createdAt: string
}

export interface CardView {
  id: string
  label: string
  state: AgentCardRow['state']
  asset: CardAsset & { contract: string }
  smartAccount: string | null
  credentialId: string | null
  /** Stroops as a decimal string; null until the account exists to ask. */
  balance: string | null
  agents: AgentView[]
  createdAt: string
}

export interface CardDetail extends CardView {
  charges: ChargeView[]
}

export interface ChargeView {
  id: string
  agentId: string
  amount: string
  destination: string
  memo: string | null
  state: CardChargeRow['state']
  txHash: string | null
  refusalCode: string | null
  note: string | null
  createdAt: string
}

/** What the browser needs to deploy the account and install the agent's rule. */
export interface DeployParams {
  networkPassphrase: string
  rpcUrl: string
  accountWasmHash: string
  webauthnVerifier: string
  ed25519Verifier: string
  spendingLimitPolicy: string
}

export interface AgentGrant {
  ruleName: string
  contextContract: string
  ed25519Verifier: string
  spendingLimitPolicy: string
  signerKeyData: string
  limitStroops: string
  periodLedgers: number
}

export interface ChargeInput {
  destination: string
  amount: string
  memo?: string | undefined
  idempotencyKey: string
}

export interface AgentCardService {
  deployParams(): DeployParams
  createCard(input: { accountId: string; ownerAddress: string; label: string; asset: CardAsset }): Promise<CardView>
  activate(
    accountId: string,
    cardId: string,
    input: { smartAccount: string; credentialId: string; wasmHash: string },
  ): Promise<CardView>
  list(accountId: string): Promise<CardView[]>
  get(accountId: string, cardId: string): Promise<CardDetail>
  fund(accountId: string, cardId: string, amount: string): Promise<CardView>
  issueAgent(
    accountId: string,
    cardId: string,
    input: { label: string; limit: string; periodLedgers?: number },
  ): Promise<{ agent: AgentView; secret: string; grant: AgentGrant }>
  confirmAgent(
    accountId: string,
    cardId: string,
    agentId: string,
    input: { ruleId: number },
  ): Promise<AgentView>
  revokeAgent(accountId: string, cardId: string, agentId: string): Promise<AgentView>
  freeze(accountId: string, cardId: string): Promise<CardView>
  unfreeze(accountId: string, cardId: string): Promise<CardView>
  charge(agentSecret: string, input: ChargeInput): Promise<ChargeView>
  /** Pays the fee for a transaction the passkey already authorised. */
  relay(input: { func: string; auth: string[] }): Promise<{ hash: string }>
}

export interface ServiceDependencies {
  db: Database
  chain: CardChain | null
}

export function createAgentCardService({ db, chain }: ServiceDependencies): AgentCardService {
  const requireChain = (): CardChain => {
    if (chain === null) {
      throw new CardError('CARD_NOT_READY', 'cards need a configured Stellar network and fee payer')
    }
    return chain
  }

  async function viewOf(card: AgentCardRow, withCharges: boolean): Promise<CardView | CardDetail> {
    const agents = await listAgents(db, card.id)
    const agentViews = await Promise.all(agents.map((agent) => agentViewOf(card, agent)))

    const balance =
      chain !== null && card.smart_account !== null
        ? await balanceOf(chain, card.asset_contract, card.smart_account).then(fromStroops, () => null)
        : null

    const view: CardView = {
      id: card.id,
      label: card.label,
      state: card.state,
      asset: { code: card.asset_code, issuer: card.asset_issuer, contract: card.asset_contract },
      smartAccount: card.smart_account,
      credentialId: card.credential_id,
      balance,
      agents: agentViews,
      createdAt: card.created_at.toISOString(),
    }

    if (!withCharges) return view
    const charges = await listCharges(db, card.id)
    return { ...view, charges: charges.map(chargeView) }
  }

  async function agentViewOf(card: AgentCardRow, agent: CardAgentRow): Promise<AgentView> {
    const windowMs = (agent.period_ledgers / LEDGERS_PER_DAY) * 86_400_000
    const spent = await settledSince(db, agent.id, new Date(Date.now() - windowMs))
    let onChain: AgentView['onChain'] = null
    if (chain !== null && card.smart_account !== null && agent.rule_id !== null) {
      const rule = await readRule(chain, card.smart_account, agent.rule_id).catch(() => null)
      const limit =
        rule === null
          ? null
          : await readLimit(chain, agent.policy_address, agent.rule_id, card.smart_account).catch(() => null)
      onChain = {
        rulePresent: rule?.signers.some((signer) => signer.keyData === agent.public_key) ?? false,
        limit: limit === null ? null : fromStroops(limit.limit),
      }
    }
    return {
      id: agent.id,
      label: agent.label,
      address: agent.address,
      ruleId: agent.rule_id,
      state: agent.state,
      limit: trimTrailingZeros(agent.limit_amount),
      periodLedgers: agent.period_ledgers,
      spent: fromStroops(stroopsOrZero(spent)),
      onChain,
      createdAt: agent.created_at.toISOString(),
    }
  }

  function chargeView(charge: CardChargeRow): ChargeView {
    return {
      id: charge.id,
      agentId: charge.agent_id,
      amount: trimTrailingZeros(charge.amount),
      destination: charge.destination,
      memo: charge.memo,
      state: charge.state,
      txHash: charge.tx_hash,
      refusalCode: charge.refusal_code,
      note: charge.note,
      createdAt: charge.created_at.toISOString(),
    }
  }

  return {
    deployParams() {
      const active = requireChain()
      return {
        networkPassphrase: active.config.networkPassphrase,
        rpcUrl: active.config.rpcUrl,
        accountWasmHash: active.config.accountWasmHash,
        webauthnVerifier: active.config.webauthnVerifier,
        ed25519Verifier: active.config.ed25519Verifier,
        spendingLimitPolicy: active.config.spendingLimitPolicy,
      }
    },

    async createCard(input) {
      const active = requireChain()
      const label = input.label.trim()
      if (label === '' || label.length > 60) {
        throw new CardError('INVALID_CARD', 'a card needs a label of 1–60 characters')
      }
      const issuer = input.asset.code === 'XLM' ? null : input.asset.issuer
      if (input.asset.code !== 'XLM' && (issuer === null || issuer === '')) {
        throw new CardError('INVALID_CARD', 'a non-native asset needs its issuer')
      }

      const card = await insertCard(db, {
        accountId: input.accountId,
        ownerAddress: input.ownerAddress,
        label,
        assetCode: input.asset.code,
        assetIssuer: issuer,
        assetContract: assetContractOf(active.config, input.asset.code, issuer),
      })
      return (await viewOf(card, false)) as CardView
    },

    async activate(accountId, cardId, input) {
      const card = await requireCard(db, accountId, cardId)
      if (card.state === 'revoked') throw new CardError('CARD_REVOKED', 'this card was revoked')
      if (!isAccountAddress(input.smartAccount) && !input.smartAccount.startsWith('C')) {
        throw new CardError('INVALID_CARD', 'a smart account is a C… address')
      }

      // The contract is the authority on itself: if the rule count cannot be
      // read, the account is not there and the card is not ready.
      const active = requireChain()
      const rules = await readRuleCount(active, input.smartAccount)
      if (rules === null) throw new CardError('CARD_NOT_READY', 'the smart account is not deployed on this network')

      const deployed = await markCardDeployed(db, card.id, {
        smartAccount: input.smartAccount,
        credentialId: input.credentialId,
        wasmHash: input.wasmHash,
      })
      return (await viewOf(deployed, false)) as CardView
    },

    async list(accountId) {
      const cards = await listCards(db, accountId)
      return Promise.all(cards.map(async (card) => (await viewOf(card, false)) as CardView))
    },

    async get(accountId, cardId) {
      const card = await requireCard(db, accountId, cardId)
      return (await viewOf(card, true)) as CardDetail
    },

    async fund(accountId, cardId, amount) {
      const card = await requireCard(db, accountId, cardId)
      if (card.smart_account === null) throw new CardError('CARD_NOT_READY', 'deploy the card before funding it')
      const active = requireChain()
      const stroops = toStroops(normalizeAmount(amount))
      await topUp(active, card, stroops)
      return (await viewOf(await requireCard(db, accountId, cardId), false)) as CardView
    },

    async issueAgent(accountId, cardId, input) {
      const card = await requireCard(db, accountId, cardId)
      if (card.state !== 'active') throw new CardError('CARD_STATE', 'activate the card before issuing an agent')
      if (card.smart_account === null) throw new CardError('CARD_NOT_READY', 'deploy the card first')

      const label = input.label.trim()
      if (label === '' || label.length > 60) {
        throw new CardError('INVALID_CARD', 'an agent needs a label of 1–60 characters')
      }

      const limit = toStroops(normalizeAmount(input.limit))
      if (limit <= 0n) throw new CardError('INVALID_LIMITS', 'a spending limit has to be more than nothing')
      const periodLedgers = input.periodLedgers ?? LEDGERS_PER_DAY
      if (periodLedgers < 1) throw new CardError('INVALID_LIMITS', 'a period is at least one ledger')

      const active = requireChain()
      const key = mintAgentKey()
      const agent = await insertAgent(db, {
        cardId: card.id,
        label,
        address: key.address,
        publicKey: key.publicKey,
        keyHash: key.hash,
        sealedSecret: seal(key.secret),
        limitAmount: trimTrailingZeros(fromStroops(limit)),
        periodLedgers,
        policyAddress: active.config.spendingLimitPolicy,
      })

      return {
        agent: await agentViewOf(card, agent),
        secret: key.secret,
        grant: {
          // The rule name is what the passkey prompt shows, so it names the agent.
          ruleName: label.slice(0, 40),
          contextContract: card.asset_contract,
          ed25519Verifier: active.config.ed25519Verifier,
          spendingLimitPolicy: active.config.spendingLimitPolicy,
          signerKeyData: key.publicKey,
          limitStroops: limit.toString(),
          periodLedgers,
        },
      }
    },

    async confirmAgent(accountId, cardId, agentId, input) {
      const card = await requireCard(db, accountId, cardId)
      const agent = await requireAgent(db, card.id, agentId)
      if (card.smart_account === null) throw new CardError('CARD_NOT_READY', 'deploy the card first')

      // Prove it, do not believe it: the rule has to exist on the account, name
      // this agent's key, and carry the spending-limit policy.
      const active = requireChain()
      const rule = await readRule(active, card.smart_account, input.ruleId)
      if (rule === null) throw new CardError('AGENT_NOT_READY', `no rule ${input.ruleId} on ${card.smart_account}`)
      if (!rule.signers.some((signer) => signer.keyData === agent.public_key)) {
        throw new CardError('AGENT_NOT_READY', 'that rule does not name this agent’s key')
      }
      if (!rule.policies.some((policy) => policy === active.config.spendingLimitPolicy)) {
        throw new CardError('AGENT_NOT_READY', 'that rule has no spending-limit policy')
      }

      const confirmed = await markAgentRule(db, agent.id, input.ruleId)
      return agentViewOf(card, confirmed)
    },

    async revokeAgent(accountId, cardId, agentId) {
      const card = await requireCard(db, accountId, cardId)
      const agent = await requireAgent(db, card.id, agentId)
      // The rule itself stays on the account until the passkey removes it; this
      // stops our own charging immediately and says so in the UI.
      const revoked = await setAgentState(db, agent.id, 'revoked')
      return agentViewOf(card, revoked)
    },

    async freeze(accountId, cardId) {
      const card = await requireCard(db, accountId, cardId)
      if (card.state === 'revoked') throw new CardError('CARD_REVOKED', 'this card was revoked')
      return (await viewOf(await setCardState(db, card.id, 'frozen'), false)) as CardView
    },

    async unfreeze(accountId, cardId) {
      const card = await requireCard(db, accountId, cardId)
      if (card.state !== 'frozen') throw new CardError('CARD_STATE', 'this card is not frozen')
      return (await viewOf(await setCardState(db, card.id, 'active'), false)) as CardView
    },

    /**
     * The browser cannot pay a fee from a passkey, and the deployer key must not
     * be shipped to it. So the browser signs the auth entry, posts `{func, auth}`
     * here, and we supply the source account and the fee. The signature is the
     * permission; nothing in this request can move money.
     */
    async relay(input) {
      const active = requireChain()
      const { server } = active
      const payer = Keypair.fromSecret(active.config.feeSecret)

      const func = xdr.HostFunction.fromXdr(input.func, 'base64')
      const auth = input.auth.map((entry) => xdr.SorobanAuthorizationEntry.fromXdr(entry, 'base64'))
      const tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
        fee: '2000000',
        networkPassphrase: active.config.networkPassphrase,
      })
        .addOperation(Operation.invokeHostFunction({ func, auth }))
        .setTimeout(60)
        .build()

      const prepared = await server.prepareTransaction(tx)
      prepared.sign(payer)
      const sent = await server.sendTransaction(prepared)
      const settled = await server.pollTransaction(sent.hash, { attempts: 30 })
      if (settled.status !== 'SUCCESS') {
        throw new CardError('CHARGE_FAILED', `relay ${settled.status.toLowerCase()}: ${sent.hash}`)
      }
      return { hash: sent.hash }
    },

    async charge(agentSecret, input) {
      const secret = agentSecret.trim()
      if (!isAgentSecret(secret)) throw new CardError('CHARGE_UNAUTHORISED', 'that is not an agent key')

      const found = await findAgentByKeyHash(db, hashAgentKey(secret))
      if (found === null) throw new CardError('CHARGE_UNAUTHORISED', 'that agent key is not on any card')
      const { agent, card } = found

      if (card.state === 'frozen') throw new CardError('CARD_FROZEN', 'this card is frozen')
      if (card.state === 'revoked') throw new CardError('CARD_REVOKED', 'this card was revoked')
      if (card.state !== 'active') throw new CardError('CARD_STATE', 'this card is not active')
      if (agent.state === 'revoked') throw new CardError('AGENT_REVOKED', 'this agent was revoked')
      if (agent.state !== 'active' || agent.rule_id === null) {
        throw new CardError('AGENT_NOT_READY', 'this agent has no rule on the card yet')
      }
      if (agent.sealed_secret === null) {
        throw new CardError('CARD_KEYS_UNAVAILABLE', 'this agent keeps its own key; the card cannot sign for it')
      }

      const existing = await findChargeByKey(db, card.id, input.idempotencyKey)
      if (existing !== null) return chargeView(existing)

      if (!isAccountAddress(input.destination)) {
        throw new CardError('INVALID_CARD', 'a charge pays a G… account')
      }
      const amount = normalizeAmount(input.amount)
      const stroops = toStroops(amount)
      const memo = normalizeMemo(input.memo)

      const charge = await insertCharge(db, {
        cardId: card.id,
        agentId: agent.id,
        idempotencyKey: input.idempotencyKey,
        amount: trimTrailingZeros(amount),
        destination: input.destination,
        memo,
      })

      const active = requireChain()
      if (card.smart_account === null) throw new CardError('CARD_NOT_READY', 'this card has no account yet')

      // A balance check costs nothing and gives the agent a 402 instead of a
      // failed transaction it would have to decode.
      const balance = await balanceOf(active, card.asset_contract, card.smart_account)
      if (balance < stroops) {
        const refused = await finishCharge(db, charge.id, {
          state: 'refused',
          txHash: null,
          refusalCode: 'CHARGE_INSUFFICIENT_FUNDS',
          note: `card holds ${fromStroops(balance)}`,
        })
        return chargeView(refused)
      }

      try {
        const agentSecret = unseal(agent.sealed_secret)
        const { txHash } = await spendFromCard(active, {
          smartAccount: card.smart_account,
          assetContract: card.asset_contract,
          destination: input.destination,
          stroops,
          agentSecret,
          ruleId: agent.rule_id,
        })
        const settled = await finishCharge(db, charge.id, {
          state: 'settled',
          txHash,
          refusalCode: null,
          note: null,
        })
        return chargeView(settled)
      } catch (error) {
        if (isCardError(error)) {
          const refused = await finishCharge(db, charge.id, {
            state: error.code === 'CHARGE_FAILED' ? 'failed' : 'refused',
            txHash: null,
            refusalCode: error.code,
            note: error.message,
          })
          return chargeView(refused)
        }
        throw error
      }
    },
  }
}

async function requireCard(db: Database, accountId: string, cardId: string): Promise<AgentCardRow> {
  const card = await findCard(db, accountId, cardId)
  if (card === null) throw new CardError('CARD_NOT_FOUND', 'no such card')
  return card
}

async function requireAgent(db: Database, cardId: string, agentId: string): Promise<CardAgentRow> {
  const agent = await findAgent(db, cardId, agentId)
  if (agent === null) throw new CardError('AGENT_NOT_FOUND', 'no such agent on this card')
  return agent
}

/**
 * Testnet only: the card is funded from the app's payer so the demo can run.
 * On mainnet the user sends from their own wallet to the address shown.
 */
async function topUp(chain: CardChain, card: AgentCardRow, stroops: bigint): Promise<void> {
  if (card.smart_account === null) throw new CardError('CARD_NOT_READY', 'this card has no account')

  const { server } = chain
  const payer = Keypair.fromSecret(chain.config.feeSecret)
  const func = xdr.HostFunction.hostFunctionTypeInvokeContract(
    new xdr.InvokeContractArgs({
      contractAddress: new Address(card.asset_contract).toScAddress(),
      functionName: 'transfer',
      args: [
        new Address(payer.publicKey()).toScVal(),
        new Address(card.smart_account).toScVal(),
        nativeToScVal(stroops, { type: 'i128' }),
      ],
    }),
  )

  const tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
    fee: '2000000',
    networkPassphrase: chain.config.networkPassphrase,
  })
    .addOperation(Operation.invokeHostFunction({ func }))
    .setTimeout(60)
    .build()

  const prepared = await server.prepareTransaction(tx)
  prepared.sign(payer)
  const sent = await server.sendTransaction(prepared)
  const settled = await server.pollTransaction(sent.hash, { attempts: 30 })
  if (settled.status !== 'SUCCESS') {
    throw new CardError('CHARGE_FAILED', `top-up ${settled.status.toLowerCase()}: ${sent.hash}`)
  }
}

/** Reads the account's rule count; a null answer means the contract is not there. */
async function readRuleCount(chain: CardChain, smartAccount: string): Promise<number | null> {
  try {
    const { server } = chain
    const payer = Keypair.fromSecret(chain.config.feeSecret)
    const tx = new TransactionBuilder(await server.getAccount(payer.publicKey()), {
      fee: '100',
      networkPassphrase: chain.config.networkPassphrase,
    })
      .addOperation(
        Operation.invokeHostFunction({
          func: xdr.HostFunction.hostFunctionTypeInvokeContract(
            new xdr.InvokeContractArgs({
              contractAddress: new Address(smartAccount).toScAddress(),
              functionName: 'get_context_rules_count',
              args: [],
            }),
          ),
        }),
      )
      .setTimeout(30)
      .build()

    const sim = await server.simulateTransaction(tx)
    if (!('result' in sim) || sim.result === undefined) return null
    return Number(scValToNative(sim.result.retval))
  } catch {
    return null
  }
}
