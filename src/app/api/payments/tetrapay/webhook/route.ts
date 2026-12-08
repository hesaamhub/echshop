import { NextRequest, NextResponse } from "next/server"
import { verifyTetraPayPayment, verifyTetraPayWebhookSignature } from "@/lib/payments/tetrapay"
import { markPaymentPaid } from "@/lib/payments/fulfillment"

/**
 * TetraPay webhook handler.
 *
 * FIX (P0): previously this endpoint verified the signature and returned 200 but
 * never touched the order, so a payment that only arrived via webhook (browser
 * closed, callback never fired) left the order `pending` forever.
 *
 * The payload's amount is NOT trusted: the authoritative state is re-fetched
 * server-to-server from TetraPay with the token, exactly like the callback.
 * Idempotency is enforced in Postgres (`payment_events.event_id` unique index).
 */
export async function POST(request: NextRequest) {
  const rawBody = await request.text()
  const signature =
    request.headers.get("x-tetrapay-signature") ||
    request.headers.get("x-signature") ||
    request.headers.get("tetrapay-signature") ||
    ""

  const signatureCheck = verifyTetraPayWebhookSignature({
    rawBody,
    signatureHeader: signature,
    secret: process.env.TETRAPAY_WEBHOOK_SECRET,
  })

  if (!signatureCheck.valid) {
    console.warn("[tetrapay/webhook] rejected:", signatureCheck.reason)
    const status = signatureCheck.reason === "WEBHOOK_SECRET_NOT_CONFIGURED" ? 503 : 401
    return NextResponse.json({ ok: false, error: signatureCheck.reason }, { status })
  }

  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(rawBody) as Record<string, unknown>
  } catch {
    return NextResponse.json({ ok: false, error: "BAD_JSON" }, { status: 400 })
  }

  const data =
    payload.data && typeof payload.data === "object"
      ? (payload.data as Record<string, unknown>)
      : payload

  const token = String(data.token ?? data.referenceCode ?? "").trim()
  if (!token) {
    return NextResponse.json({ ok: false, error: "MISSING_TOKEN" }, { status: 400 })
  }

  const eventId = String(
    payload.event_id ?? payload.eventId ?? payload.id ?? `wh_${token}`,
  ).slice(0, 200)

  try {
    // authoritative amount/status straight from the gateway
    const verification = await verifyTetraPayPayment({ token })

    if (verification.status !== "paid") {
      // acknowledge non-success statuses so the gateway stops retrying
      return NextResponse.json({ ok: true, ignored: true, status: verification.status })
    }
    if (!verification.orderId) {
      return NextResponse.json({ ok: false, error: "MISSING_ORDER_ID" }, { status: 422 })
    }

    const outcome = await markPaymentPaid({
      orderNumber: verification.orderId,
      amountToman: verification.amountToman,
      gatewayToken: verification.token,
      gatewayRefId: verification.token,
      eventId,
    })

    if (!outcome.ok) {
      // 5xx so the gateway retries; the DB path is idempotent, retries are safe
      console.error("[tetrapay/webhook] fulfillment failed:", outcome)
      return NextResponse.json({ ok: false, error: outcome.reason }, { status: 500 })
    }

    return NextResponse.json({ ...outcome, ok: true })
  } catch (error) {
    console.error("[tetrapay/webhook] error:", error)
    return NextResponse.json({ ok: false, error: "WEBHOOK_FAILED" }, { status: 500 })
  }
}
