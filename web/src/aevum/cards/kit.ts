"use client";

/**
 * The passkey half of a card.
 *
 * A card is a smart account owned by a passkey on this device. The server never
 * sees that key and cannot sign for it, so every mutation here is a fingerprint
 * prompt: deploying the account, putting an agent's rule on it, or taking that
 * rule away again.
 *
 * Fees are relayed. The browser produces the signed auth entry and posts it to
 * our own `/cards/relay`; the server supplies the source account and pays. That
 * is the only reason `relayerUrl` points at the API instead of a vendor.
 */
import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import {
  LocalStorageAdapter,
  MemoryStorage,
  SmartAccountKit,
  createCallContractContext,
  createEd25519Signer,
  createSpendingLimitParams,
} from "smart-account-kit";

import type { CardAgentGrant, CardNetwork } from "../api/types";
import { env } from "../env";

/** A passkey is bound to a domain, so the relying party is this host, not a constant. */
function relyingParty(): string {
  if (typeof window === "undefined") return "localhost";
  return window.location.hostname;
}

export function createCardKit(network: CardNetwork): SmartAccountKit {
  const storage = typeof window === "undefined" ? new MemoryStorage() : new LocalStorageAdapter();
  return new SmartAccountKit({
    rpcUrl: network.rpcUrl,
    networkPassphrase: network.networkPassphrase,
    accountWasmHash: network.accountWasmHash,
    webauthnVerifierAddress: network.webauthnVerifier,
    ed25519VerifierAddress: network.ed25519Verifier,
    storage,
    webAuthn: { startRegistration, startAuthentication },
    rpId: relyingParty(),
    rpName: "Aevum",
    relayerUrl: `${env.apiUrl}/cards/relay`,
    indexerUrl: false,
  });
}

export interface DeployedCard {
  smartAccount: string;
  credentialId: string;
  wasmHash: string;
}

/** Creates the account. The passkey prompt is the account's birth certificate. */
export async function deployCard(
  network: CardNetwork,
  label: string,
  onStep?: (step: string) => void,
): Promise<DeployedCard> {
  const kit = createCardKit(network);
  onStep?.("Waiting for your passkey");
  const wallet = await kit.createWallet(label, `Aevum · ${label}`, { autoSubmit: true });
  return {
    smartAccount: wallet.contractId,
    credentialId: wallet.credentialId,
    wasmHash: network.accountWasmHash,
  };
}

/**
 * Puts an agent on the account: one rule, one key, one spending limit.
 *
 * The limit is installed as a policy on the rule, which is what the contract
 * evaluates on every charge. Neither the server nor whoever holds the agent's
 * key can raise it; only this passkey can, and it would say so on screen.
 */
export async function installAgent(
  network: CardNetwork,
  grant: CardAgentGrant,
  contextContract: string,
  onStep?: (step: string) => void,
): Promise<number> {
  const kit = createCardKit(network);
  const context = createCallContractContext(contextContract);
  const signer = createEd25519Signer(network.ed25519Verifier, Buffer.from(grant.signerKeyData, "hex"));

  onStep?.("Waiting for your passkey");
  const added = await kit.rules.add(context, grant.ruleName, [signer], new Map());
  const rule = await kit.signAndSubmitAdmin(added);
  if (rule.success !== true) throw new Error("the account refused the new rule");

  const rules = await kit.rules.getAll(context);
  const ruleId = rules[rules.length - 1]?.id;
  if (ruleId === undefined) throw new Error("the rule was created but cannot be read back");

  onStep?.("Installing the spending limit");
  const params = kit.convertPolicyParams(
    "spending_limit",
    createSpendingLimitParams(BigInt(grant.limitStroops), grant.periodLedgers),
  );
  const limit = await kit.policies.add(ruleId, grant.spendingLimitPolicy, params);
  const installed = await kit.signAndSubmitAdmin(limit);
  if (installed.success !== true) throw new Error("the account refused the spending limit");
  return ruleId;
}

/** Removes the rule, which is the only thing that stops an agent at the source. */
export async function removeAgent(
  network: CardNetwork,
  ruleId: number,
  onStep?: (step: string) => void,
): Promise<void> {
  const kit = createCardKit(network);
  onStep?.("Waiting for your passkey");
  const removal = await kit.rules.remove(ruleId);
  const removed = await kit.signAndSubmitAdmin(removal);
  if (removed.success !== true) throw new Error("the account kept the rule; nothing changed");
}
