import { getSupabaseAdminClient } from "@/lib/supabase/admin"

export type FulfillmentOutcome =
  | { ok: true; duplicate?: boolean; checkoutGroup?: string; ordersUpdated?: number; delivered?: number }
  | { ok: false; reason: string }

/**
 * Single idempotent entry point for "this payment succeeded".
 * Both the browser callback and the webhook call it, so a duplicate delivery
 * (retry, double redirect, two instances) can never fulfil twice.
 *
 * All the work happens in Postgres (`app.mark_payment_paid`):
 *  - durable event idempotency via `payment_events.event_id` (was an in-memory Set)
 *  - amount is compared against the stored intent, not the request
 *  - the whole checkout group is marked paid (was: only one order ever mattered)
 *  - stock-backed lines are delivered atomically with `FOR UPDATE SKIP LOCKED`
 *  - the discount is redeemed exactly once (`discount_redemptions`)
 */
export async function markPaymentPaid(input: {
  orderNumber: string
  amountToman: number
  gatewayToken?: string
  gatewayRefId?: string
  eventId?: string
}): Promise<FulfillmentOutcome> {
  if (!input.orderNumber) return { ok: false, reason: "MISSING_ORDER_NUMBER" }
  if (!Number.isFinite(input.amountToman) || input.amountToman < 0) {
    return { ok: false, reason: "INVALID_AMOUNT" }
  }

  try {
    const { data, error } = await getSupabaseAdminClient().rpc("mark_payment_paid", {
      p_order_number: input.orderNumber,
      p_amount_toman: Math.round(input.amountToman),
      p_gateway_token: input.gatewayToken ?? null,
      p_gateway_ref_id: input.gatewayRefId ?? null,
      p_event_id: input.eventId ?? null,
    })
    if (error) {
      console.error("[fulfillment] rpc error:", error.message)
      return { ok: false, reason: error.message }
    }
    return data as FulfillmentOutcome
  } catch (error) {
    console.error("[fulfillment] unexpected:", error)
    return { ok: false, reason: "FULFILLMENT_FAILED" }
  }
}
