import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@supabase/supabase-js"
import {
  buildSecureCookieHeader,
  isTrustedSameOriginRequest,
  resolveAppOrigin,
  signCookiePayload,
} from "@/lib/payments/sessionSecurity"
import {
  createTetraPayPayment,
  isTetraPayConfigured,
  isTetraPayWebhookConfigured,
} from "@/lib/payments/tetrapay"
import {
  PENDING_PAYMENT_COOKIE,
  type PaymentGatewayId,
  type PendingPaymentCookiePayload,
} from "@/lib/payments/types"
import { getSupabaseAdminClient } from "@/lib/supabase/admin"
import { checkRateLimit } from "@/lib/security/rateLimit"

type CreatePaymentBody = {
  gateway?: unknown
  checkoutGroup?: unknown
  payerName?: unknown
  payerEmail?: unknown
  payerPhone?: unknown
}

/**
 * Creates a payment intent for an existing checkout group.
 *
 * The amount is NEVER taken from the request body (previously any client could
 * post `amountToman: 1000` for a 2,000,000 toman cart). The amount is read back
 * from the orders that `app.create_orders` produced, which themselves come from
 * server-side pricing.
 */
export async function POST(request: NextRequest) {
  if (!isTrustedSameOriginRequest(request)) {
    return NextResponse.json(
      { ok: false, code: "FORBIDDEN_ORIGIN", error: "درخواست از مبدا نامعتبر رد شد." },
      { status: 403 },
    )
  }

  const rate = await checkRateLimit("payments_create", request, { limit: 30, windowSeconds: 600 })
  if (!rate.allowed) {
    return NextResponse.json(
      { ok: false, code: "RATE_LIMITED", error: "تعداد درخواست‌های پرداخت زیاد است. کمی بعد تلاش کنید." },
      { status: 429, headers: { "Cache-Control": "no-store" } },
    )
  }

  const authHeader = request.headers.get("authorization") || ""
  const accessToken = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : ""
  if (!accessToken) {
    return NextResponse.json(
      { ok: false, code: "AUTH_REQUIRED", error: "برای پرداخت وارد حساب کاربری شوید." },
      { status: 401 },
    )
  }

  let body: CreatePaymentBody
  try {
    body = (await request.json()) as CreatePaymentBody
  } catch {
    return NextResponse.json(
      { ok: false, code: "BAD_JSON", error: "ساختار درخواست نامعتبر است." },
      { status: 400 },
    )
  }

  const gateway: PaymentGatewayId | null = body.gateway === "tetrapay" ? "tetrapay" : null
  if (!gateway) {
    return NextResponse.json(
      { ok: false, code: "INVALID_GATEWAY", error: "درگاه پرداخت انتخاب‌شده معتبر نیست." },
      { status: 400 },
    )
  }

  const checkoutGroup = typeof body.checkoutGroup === "string" ? body.checkoutGroup.trim() : ""
  if (!/^[0-9a-f-]{36}$/i.test(checkoutGroup)) {
    return NextResponse.json(
      { ok: false, code: "INVALID_CHECKOUT", error: "شناسهٔ سبد پرداخت نامعتبر است." },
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

  const payerEmail = typeof body.payerEmail === "string" ? body.payerEmail.trim().slice(0, 254) : undefined
  const payerPhone = typeof body.payerPhone === "string" ? body.payerPhone.trim().slice(0, 24) : undefined

  try {
    const userClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${accessToken}` } },
    })

    const {
      data: { user },
      error: authError,
    } = await userClient.auth.getUser(accessToken)
    if (authError || !user) {
      return NextResponse.json(
        { ok: false, code: "AUTH_REQUIRED", error: "نشست کاربری معتبر نیست. دوباره وارد شوید." },
        { status: 401 },
      )
    }

    // RLS limits this read to the caller's own orders
    const { data: orders, error: ordersError } = await userClient
      .from("orders")
      .select("order_number,amount,status,checkout_group,created_at")
      .eq("checkout_group", checkoutGroup)
      .order("created_at")
    if (ordersError) throw ordersError
    if (!orders || orders.length === 0) {
      return NextResponse.json(
        { ok: false, code: "ORDERS_NOT_FOUND", error: "سفارش مرتبط با این پرداخت یافت نشد." },
        { status: 404 },
      )
    }
    if (orders.some((order) => order.status !== "pending")) {
      return NextResponse.json(
        { ok: false, code: "ALREADY_PROCESSED", error: "این سفارش قبلاً پرداخت یا بسته شده است." },
        { status: 409 },
      )
    }

    // authoritative amount: sum of the server-priced orders in this group
    const amountToman = orders.reduce((sum, order) => sum + Number(order.amount ?? 0), 0)
    if (!Number.isFinite(amountToman) || amountToman < 1000 || amountToman > 200_000_000) {
      return NextResponse.json(
        { ok: false, code: "INVALID_AMOUNT", error: "مبلغ سفارش در بازه مجاز درگاه نیست." },
        { status: 422 },
      )
    }

    if (!isTetraPayConfigured()) {
      return NextResponse.json(
        {
          ok: false,
          code: "GATEWAY_NOT_CONFIGURED",
          gateway: "tetrapay",
          error: "کلید API درگاه تتراپی (TETRAPAY_API_KEY) هنوز روی سرور تنظیم نشده است.",
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      )
    }

    const origin = resolveAppOrigin(request)
    const isHttps = origin.startsWith("https://")
    const intentNumber = `PAY-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
      .toUpperCase()
      .slice(0, 64)

    // store the intent first so a webhook that arrives before the redirect still resolves
    const admin = getSupabaseAdminClient()
    const { error: intentError } = await admin.from("payment_intents").insert({
      id: intentNumber,
      order_number: intentNumber,
      user_id: user.id,
      checkout_group: checkoutGroup,
      amount_toman: amountToman,
      gateway: "tetrapay",
      status: "created",
    })
    if (intentError) throw intentError

    const created = await createTetraPayPayment({
      amountToman,
      orderId: intentNumber,
      callbackUrl: `${origin}/api/payments/tetrapay/callback`,
      webhookUrl:
        isHttps && isTetraPayWebhookConfigured()
          ? `${origin}/api/payments/tetrapay/webhook`
          : undefined,
      description: `پرداخت ${orders.length} سفارش در فروشگاه اچ‌شاپ`,
      customerPhone: payerPhone,
      customerEmail: payerEmail,
    })

    await admin
      .from("payment_intents")
      .update({ token: created.referenceCode, payment_url: created.paymentUrl })
      .eq("id", intentNumber)

    const pendingPayload: PendingPaymentCookiePayload = {
      gateway: "tetrapay",
      orderId: created.orderId,
      amountToman: created.amountToman,
      referenceCode: created.referenceCode,
      createdAt: Date.now(),
    }

    const response = NextResponse.json(
      {
        ok: true,
        gateway: created.gateway,
        orderId: created.orderId,
        paymentUrl: created.paymentUrl,
        botPaymentUrl: created.botPaymentUrl,
        referenceCode: created.referenceCode,
        amountToman: created.amountToman,
        amountRial: created.amountRial,
        sandbox: created.sandbox,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    )
    response.headers.append(
      "Set-Cookie",
      buildSecureCookieHeader(PENDING_PAYMENT_COOKIE, signCookiePayload(pendingPayload), {
        maxAge: 1800,
        isHttps,
      }),
    )
    return response
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : ""
    const isAmountError = rawMsg.includes("AMOUNT_OUT_OF_RANGE")
    console.error("[payments/create] failed:", rawMsg)
    return NextResponse.json(
      {
        ok: false,
        code: isAmountError ? "AMOUNT_OUT_OF_RANGE" : "GATEWAY_ERROR",
        gateway,
        error: isAmountError
          ? "مبلغ سفارش خارج از بازه مجاز درگاه پرداخت است."
          : "اتصال به درگاه پرداخت با خطا مواجه شد. لطفا تنظیمات درگاه را بررسی کنید یا دوباره تلاش کنید.",
      },
      { status: isAmountError ? 422 : 502, headers: { "Cache-Control": "no-store" } },
    )
  }
}
