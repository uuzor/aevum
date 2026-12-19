import { NextResponse } from "next/server";
import { isAddress, parseUnits } from "viem";
import { InvoiceError, createInvoiceOffer, getInvoice, publicInvoice } from "@/lib/invoices.server";

/**
 * POST /api/invoices {amount, memo?, payTo?} — create an x402 invoice offer.
 * GET  /api/invoices?id=… — fetch one invoice (status + payment requirements).
 */
export const runtime = "nodejs";

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });
const MAX_AMOUNT = parseUnits("1000000", 6);

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return fail("Invalid JSON.");
  }

  const amount = typeof body.amount === "string" || typeof body.amount === "number" ? String(body.amount) : "";
  if (!/^\d+(\.\d{1,6})?$/.test(amount) || parseUnits(amount, 6) <= 0n) {
    return fail("Enter an amount above zero, up to 6 decimal places.");
  }
  if (parseUnits(amount, 6) > MAX_AMOUNT) return fail("Amount is too large for a single invoice.");

  const memo = typeof body.memo === "string" ? body.memo.trim().slice(0, 120) : "";
  const payToRaw = typeof body.payTo === "string" && body.payTo.trim() ? body.payTo.trim() : process.env.QDAY_PAY_TO?.trim();
  if (!payToRaw || !isAddress(payToRaw)) {
    return fail("A recipient wallet address is required. Connect a wallet, or set QDAY_PAY_TO on the server.");
  }

  try {
    const invoice = await createInvoiceOffer({ amount, payTo: payToRaw, memo: memo || undefined });
    return NextResponse.json({ invoice: publicInvoice(invoice) }, { status: 201 });
  } catch (e) {
    if (e instanceof InvoiceError) return fail(e.message, e.status);
    // SDK/configuration errors: the message never contains the API key.
    return fail(e instanceof Error ? e.message : "Could not create the invoice.", 502);
  }
}

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const invoice = id ? getInvoice(id) : undefined;
  if (!invoice) return fail("Invoice not found.", 404);
  return NextResponse.json({ invoice: publicInvoice(invoice) });
}
