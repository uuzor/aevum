import {
  HttpFacilitatorClient,
  PaymentGate,
  QDAY_TESTNET,
  QDay,
  encodeHeader,
  withMetadata,
  type PaymentPayload,
  type PaymentRequirements,
} from "@qday/sdk";

/**
 * Invoices on the published QDay Merchant SDK (`@qday/sdk`, x402).
 *
 * This is the server half of an invoice: `createInvoiceOffer` prices an
 * amount as x402 `PaymentRequirements` (the `exact` EIP-3009 scheme on
 * eip155:44005 / tUSD8), and `settleInvoice` verifies the payer's signed
 * authorization with the facilitator and settles it once.
 *
 * Two configurations, picked per process:
 *  - `QDAY_API_KEY` set (qday_test_… from the Merchant Portal): the `QDay`
 *    gate. It confirms the key, names the merchant, and marks the payTo
 *    address alive with the Merchant API — which the facilitator requires
 *    before it will settle to that address.
 *  - No key: a bare `PaymentGate` against the sandbox facilitator
 *    (`https://signet.qday.info`) pointed at whatever `payTo` each invoice
 *    names. Offers and verification work; settlement still passes through
 *    the facilitator, which may refuse an address it does not know.
 *
 * The payer half (signing `TransferWithAuthorization`) lives in the
 * /request/pay page. Invoices are held in memory, like the relay's rate
 * limits: fine on one server process, not across serverless instances.
 */

/** How long a quote stays payable. Must exceed the facilitator's settle path (~45s). */
export const INVOICE_TIMEOUT_SECONDS = 3600;
const NETWORK = QDAY_TESTNET.network;
const FACILITATOR_URL = "https://signet.qday.info";

export class InvoiceError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface InvoiceRecord {
  id: string;
  /** Human units, e.g. "9.99". */
  amount: string;
  payTo: string;
  memo?: string;
  requirements: PaymentRequirements;
  createdAt: number;
  expiresAt: number;
  status: "open" | "paid" | "expired";
  transaction?: string;
  payer?: string;
}

// One gate per configuration shape, reused across requests in this process.
let cachedGate: { mode: "merchant" | "bare"; gate: PaymentGate } | undefined;

function invoiceGate(): PaymentGate {
  const apiKey = process.env.QDAY_API_KEY?.trim();
  const mode = apiKey ? "merchant" : "bare";
  if (cachedGate?.mode === mode) return cachedGate.gate;

  const gate = apiKey
    ? new QDay({
        apiKey,
        maxTimeoutSeconds: INVOICE_TIMEOUT_SECONDS,
        ...(process.env.QDAY_FACILITATOR_URL ? { facilitatorUrl: process.env.QDAY_FACILITATOR_URL } : {}),
        ...(process.env.QDAY_MERCHANT_API_URL ? { merchantApiUrl: process.env.QDAY_MERCHANT_API_URL } : {}),
      })
    : new PaymentGate({
        facilitator: new HttpFacilitatorClient({
          url: process.env.QDAY_FACILITATOR_URL?.trim() || FACILITATOR_URL,
        }),
        networks: [QDAY_TESTNET],
        maxTimeoutSeconds: INVOICE_TIMEOUT_SECONDS,
      });

  cachedGate = { mode, gate };
  return gate;
}

const invoices = new Map<string, InvoiceRecord>();

export function getInvoice(id: string): InvoiceRecord | undefined {
  const invoice = invoices.get(id);
  if (invoice && invoice.status === "open" && Date.now() > invoice.expiresAt) {
    invoice.status = "expired";
  }
  return invoice;
}

/** The shape the browser gets: everything needed to pay, nothing sensitive. */
export function publicInvoice(invoice: InvoiceRecord) {
  return {
    id: invoice.id,
    amount: invoice.amount,
    payTo: invoice.payTo,
    memo: invoice.memo,
    network: invoice.requirements.network,
    asset: invoice.requirements.asset,
    scheme: invoice.requirements.scheme,
    expiresAt: new Date(invoice.expiresAt).toISOString(),
    status: invoice.status,
    transaction: invoice.transaction,
    paymentUrl: `/request/pay?id=${invoice.id}`,
    requirements: invoice.requirements,
  };
}

export async function createInvoiceOffer(args: {
  /** Human units as a decimal string, e.g. "9.99" (tUSD8, 6 decimals). */
  amount: string;
  payTo: string;
  memo?: string;
}): Promise<InvoiceRecord> {
  const gate = invoiceGate();
  const id = `inv_${crypto.randomUUID()}`;
  const offers = await gate.offers({ price: args.amount, payTo: args.payTo });
  const picked =
    offers.find((offer) => offer.scheme === "exact" && offer.network === NETWORK) ?? offers[0];
  if (!picked) throw new InvoiceError("The facilitator offered no way to pay this invoice.", 502);

  const requirements = withMetadata(picked, {
    order_id: id,
    ...(args.memo ? { product_name: args.memo } : {}),
  });

  const now = Date.now();
  const invoice: InvoiceRecord = {
    id,
    amount: args.amount,
    payTo: args.payTo,
    memo: args.memo,
    requirements,
    createdAt: now,
    expiresAt: now + requirements.maxTimeoutSeconds * 1000,
    status: "open",
  };
  invoices.set(id, invoice);
  return invoice;
}

export type SettleResult =
  | { ok: true; transaction: string; payer?: string }
  | { ok: false; stage: "verify" | "settle"; error: string; broadcast?: boolean; transaction?: string };

/**
 * Verifies the payer's signed x402 payment against the stored offer, then
 * settles it through the facilitator. The stored requirements — never the
 * client's copy — are what the payment is checked against.
 */
export async function settleInvoice(
  id: string,
  payload: PaymentPayload,
  resourceUrl: string,
): Promise<SettleResult> {
  const invoice = getInvoice(id);
  if (!invoice) throw new InvoiceError("Invoice not found.", 404);
  if (invoice.status === "paid") throw new InvoiceError("This invoice is already paid.", 409);
  if (invoice.status === "expired") throw new InvoiceError("This invoice has expired. Ask for a new one.", 410);

  const req = invoice.requirements;
  const accepted = payload.accepted;
  if (
    !accepted ||
    accepted.scheme !== req.scheme ||
    accepted.network !== req.network ||
    accepted.asset !== req.asset ||
    accepted.amount !== req.amount ||
    accepted.payTo !== req.payTo
  ) {
    throw new InvoiceError("The payment doesn't match this invoice's amount or recipient.", 400);
  }

  const gate = invoiceGate();
  const outcome = await gate.verify({
    paymentHeader: encodeHeader(payload),
    resource: { url: resourceUrl, description: invoice.memo },
    accepts: [req],
    metadata: { order_id: id },
  });
  if (!outcome.ok) {
    return { ok: false, stage: "verify", error: outcome.response.body.error ?? "The facilitator rejected this payment." };
  }

  const settled = await gate.settle(outcome.payment, { order_id: id });
  if (!settled.ok) {
    return {
      ok: false,
      stage: "settle",
      broadcast: settled.broadcast,
      transaction: settled.settlement.transaction || undefined,
      error: settled.settlement.errorMessage ?? settled.settlement.errorReason ?? "Settlement failed.",
    };
  }

  invoice.status = "paid";
  invoice.transaction = settled.settlement.transaction;
  invoice.payer = settled.settlement.payer ?? outcome.payment.payer;
  return { ok: true, transaction: settled.settlement.transaction, payer: invoice.payer };
}
