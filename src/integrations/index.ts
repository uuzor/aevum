import { ConfigError, loadIntegrationsConfig } from './config.ts'
import type { FystackConfig, GaianConfig, GaianEnvironment, IntegrationsConfig } from './config.ts'
import { IntegrationError, isIntegrationError, isProviderCode } from './errors.ts'
import type { IntegrationName } from './errors.ts'
import { createFystackClient } from './fystack.ts'
import type {
  CallOptions,
  FystackBalance,
  FystackClient,
  FystackDepositAddress,
  FystackPolicy,
  FystackPolicyRule,
  FystackTransaction,
  FystackWalletSummary,
  FystackWithdrawal,
  FystackWithdrawalStatus,
  FystackWorkspaceBalance,
  PolicyMutation,
  WithdrawalInput,
  WithdrawalSubmission,
} from './fystack.ts'
import { createGaianClient, decodeDepositTransaction } from './gaian.ts'
import type { DecodedDeposit, GaianClientApi, GaianOrder, StellarNetwork } from './gaian.ts'

export {
  ConfigError,
  IntegrationError,
  createFystackClient,
  createGaianClient,
  decodeDepositTransaction,
  isIntegrationError,
  isProviderCode,
  loadIntegrationsConfig,
}

export type {
  CallOptions,
  DecodedDeposit,
  FystackBalance,
  FystackClient,
  FystackConfig,
  FystackDepositAddress,
  FystackPolicy,
  FystackPolicyRule,
  FystackTransaction,
  FystackWalletSummary,
  FystackWithdrawal,
  FystackWithdrawalStatus,
  FystackWorkspaceBalance,
  GaianClientApi,
  GaianConfig,
  GaianEnvironment,
  GaianOrder,
  IntegrationName,
  IntegrationsConfig,
  PolicyMutation,
  StellarNetwork,
  WithdrawalInput,
  WithdrawalSubmission,
}

export interface Integrations {
  fystack: FystackClient
  gaian: GaianClientApi
}

export function createIntegrations(
  config: IntegrationsConfig = loadIntegrationsConfig(),
): Integrations {
  return {
    fystack: createFystackClient(config.fystack),
    gaian: createGaianClient(config.gaian),
  }
}
