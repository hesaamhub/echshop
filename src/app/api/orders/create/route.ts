import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@supabase/supabase-js"
import { getSupabaseAdminClient } from "@/lib/supabase/admin"
import { checkRateLimit } from "@/lib/security/rateLimit"

/**
 * Order creation. This is the ONLY path that can create payable orders.
 *
 * Security properties (was: client-side `createOrder` trusting body amounts):
 *  - prices, discounts, usage limits & expiry are computed in Postgres (`app.create_orders`)
 *  - the caller must present a valid Supabase access token; the order is bound to that uid
 *  - returned order numbers/amounts are authoritative, never echoed from the request
 */
export async function POST(request: NextRequest) {
  const rate = await checkRateLimit("orders_create", request, { limit: 20, windowSeconds: 600 })
  if (!rate.allowed) {
    return NextResponse.json(
      { ok: false, code: "RATE_LIMITED", error: "تعداد درخواست‌ها زیاد است. کمی بعد تلاش کنید." },
      { status: 429, headers: { "Cache-Control": "no-store" } },
    )
  }

  const authHeader = request.headers.get("authorization") || ""
  const accessToken = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : ""
  if (!accessToken) {
    return NextResponse.json(
      { ok: false, code: "AUTH_REQUIRED", error: "برای ثبت سفارش وارد حساب کاربری شوید." },
      { status: 401 },
    )
  }

  let body: {
    items?: unknown
    customerName?: unknown
    customerEmail?: unknown
    customerPhone?: unknown
    discountCode?: unknown
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { ok: false, code: "BAD_JSON", error: "ساختار درخواست نامعتبر است." },
      { status: 400 },
    )
  }

  const items = Array.isArray(body.items)
    ? body.items
        .slice(0, 20)
        .map((item) => {
          const row = item as { productId?: unknown; planId?: unknown; quantity?: unknown }
          return {
            productId: typeof row.productId === "string" ? row.productId.trim() : "",
            planId: typeof row.planId === "string" ? row.planId.trim() : "",
            quantity: Math.round(Number(row.quantity) || 0),
          }
        })
        .filter((item) => item.productId && item.planId)
    : []

  if (items.length === 0) {
    return NextResponse.json(
      { ok: false, code: "EMPTY_CART", error: "سبد خرید خالی است." },
      { status: 400 },
    )
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!url || !anonKey) {
    return NextResponse.json(
      { ok: false, code: "DB_NOT_CONFIGURED", error: "اتصال دیتابیس پیکربندی نشده است." },
      { status: 503 },
    )
  }

  try {
    // call the RPC as the end user so auth.uid() inside the function is the buyer
    const userClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
    })

    const { data, error } = await userClient.rpc("create_orders", {
      p_items: items,
      p_customer: {
        name: typeof body.customerName === "string" ? body.customerName.trim() : "",
        email: typeof body.customerEmail === "string" ? body.customerEmail.trim() : "",
        phone: typeof body.customerPhone === "string" ? body.customerPhone.trim() : "",
      },
      p_discount_code:
        typeof body.discountCode === "string" && body.discountCode.trim()
          ? body.discountCode.trim().toUpperCase()
          : null,
    })

    if (error) {
      const message = error.message || ""
      const map: Record<string, [number, string]> = {
        AUTH_REQUIRED: [401, "برای ثبت سفارش وارد حساب کاربری شوید."],
        NAME_REQUIRED: [400, "نام خریدار را وارد کنید."],
        EMAIL_INVALID: [400, "ایمیل خریدار نامعتبر است."],
        AMOUNT_TOO_LOW: [400, "مبلغ سفارش کمتر از حد مجاز درگاه است."],
        INVALID_QUANTITY: [400, "تعداد سفارش نامعتبر است."],
      }
      const key = Object.keys(map).find((code) => message.includes(code))
      if (key) {
        return NextResponse.json(
          { ok: false, code: key, error: map[key][1] },
          { status: map[key][0] },
        )
      }
      if (message.includes("PRODUCT_NOT_FOUND") || message.includes("PLAN_NOT_FOUND")) {
        return NextResponse.json(
          {
            ok: false,
            code: "CATALOG_MISMATCH",
            error: "یکی از محصولات سبد خرید دیگر موجود نیست. سبد را به‌روزرسانی کنید.",
          },
          { status: 409 },
        )
      }
      console.error("[orders/create] rpc error:", message)
      return NextResponse.json(
        { ok: false, code: "ORDER_FAILED", error: "ثبت سفارش انجام نشد. دوباره تلاش کنید." },
        { status: 500 },
      )
    }

    // best-effort notification seeding; failures must not break checkout
    try {
      getSupabaseAdminClient()
    } catch {
      /* admin key optional here */
    }

    return NextResponse.json({ ok: true, order: data }, { headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("[orders/create] unexpected:", error)
    return NextResponse.json(
      { ok: false, code: "ORDER_FAILED", error: "ثبت سفارش انجام نشد. دوباره تلاش کنید." },
      { status: 500 },
    )
  }
}
