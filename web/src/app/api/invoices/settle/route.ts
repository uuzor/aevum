import { NextResponse } from "next/server";
import type { PaymentPayload } from "@qday/sdk";
import { InvoiceError, settleInvoice } from "@/lib/invoices.server";

/**
 * POST /api/invoices/settle {invoiceId, payload}
 * Verifies the payer's signed x402 (`exact` / EIP-3009) payment against the
 * stored invoice offer and settles it once through the facilitator.
 */
export const runtime = "nodejs";

const fail = (error: string, status = 400, extra?: Record<string, unknown>) =>
  NextResponse.json({ error, ...extra }, { status });

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail("Invalid JSON.");
  }

  const invoiceId = typeof body.invoiceId === "string" ? body.invoiceId : "";
  const payload = body.payload as PaymentPayload | undefined;
  if (
    !invoiceId ||
    !payload ||
    typeof payload !== "object" ||
    typeof payload.x402Version !== "number" ||
    !payload.accepted ||
    typeof payload.payload !== "object" ||
    payload.payload === null
  ) {
    return fail("Malformed payment.");
  }

  const url = new URL(req.url);
  const resourceUrl = `${url.origin}/request/pay?id=${invoiceId}`;

  try {
    const result = await settleInvoice(invoiceId, payload, resourceUrl);
    if (!result.ok) {
      return fail(result.error, 402, {
        stage: result.stage,
        ...(result.transaction ? { transaction: result.transaction } : {}),
        ...(result.broadcast !== undefined ? { broadcast: result.broadcast } : {}),
      });
    }
    return NextResponse.json({ ok: true, transaction: result.transaction, payer: result.payer });
  } catch (e) {
    if (e instanceof InvoiceError) return fail(e.message, e.status);
    return fail(e instanceof Error ? e.message : "Settlement failed.", 502);
  }
}
