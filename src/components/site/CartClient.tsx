"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { Minus, Plus, ShoppingBag, Trash2, X } from "lucide-react"
import BrandIcon from "@/components/site/BrandIcon"
import { useSession } from "@/components/providers/SessionProvider"
import { useCart } from "@/lib/cartStore"
import { priceCart, type PricedCart } from "@/lib/data/repository"
import { useCatalog } from "@/lib/data/useCatalog"
import { deliveryLabels } from "@/lib/types"
import { num, toman } from "@/lib/utils"

function discountMessage(cart: PricedCart | null): { text: string; ok: boolean } | null {
  if (!cart || !cart.discountReason) return null
  switch (cart.discountReason) {
    case "NOT_FOUND":
      return { ok: false, text: "این کد تخفیف وجود ندارد. املای آن را بررسی کنید." }
    case "INACTIVE":
      return { ok: false, text: "این کد تخفیف غیرفعال شده است." }
    case "EXPIRED":
      return { ok: false, text: "مهلت استفاده از این کد تخفیف به پایان رسیده است." }
    case "LIMIT_REACHED":
      return { ok: false, text: "ظرفیت استفاده از این کد تخفیف تکمیل شده است." }
    case "MIN_ORDER":
      return {
        ok: false,
        text: `این کد برای سبدهای بالای ${toman(cart.discountMinOrder ?? 0)} تومان است.`,
      }
    case "FIRST_PURCHASE_ONLY":
      return { ok: false, text: "این کد فقط برای اولین خرید قابل استفاده است." }
    default:
      return null
  }
}

export default function CartClient() {
  const { user } = useSession()
  const { products } = useCatalog()
  const { items, lines, appliedDiscount, updateQty, remove, applyDiscount } = useCart(products)
  const [codeInput, setCodeInput] = useState(appliedDiscount?.code ?? "")
  const [checkingCode, setCheckingCode] = useState(false)
  const [priced, setPriced] = useState<PricedCart | null>(null)
  const [priceError, setPriceError] = useState("")
  const requestIdRef = useRef(0)

  /* Totals always come from the server (`app.price_cart`) — the browser no longer
     computes discounts or prices, so a tampered localStorage cannot change what
     the user is charged. */
  useEffect(() => {
    if (items.length === 0) {
      setPriced(null)
      return
    }
    const requestId = ++requestIdRef.current
    let cancelled = false
    setCheckingCode(true)
    priceCart(items, appliedDiscount?.code ?? undefined)
      .then((result) => {
        if (cancelled || requestId !== requestIdRef.current) return
        setPriced(result)
        setPriceError("")
      })
      .catch(() => {
        if (cancelled || requestId !== requestIdRef.current) return
        setPriceError("محاسبهٔ سبد خرید ممکن نشد. اتصال خود را بررسی کنید.")
      })
      .finally(() => {
        if (cancelled || requestId !== requestIdRef.current) return
        setCheckingCode(false)
      })
    return () => {
      cancelled = true
    }
  }, [items, appliedDiscount?.code])

  const subtotal = priced?.subtotal ?? lines.reduce((sum, line) => sum + line.plan.price * line.quantity, 0)
  const discount = priced?.discountAmount ?? 0
  const total = priced?.total ?? Math.max(0, subtotal - discount)
  const notice = discountMessage(priced)
  const appliedOk = Boolean(priced?.discountCode)

  function handleApplyDiscount() {
    const clean = codeInput.trim().toUpperCase()
    if (!clean) {
      applyDiscount(null)
      return
    }
    applyDiscount({ code: clean })
  }

  if (lines.length === 0) {
    return (
      <div className="rounded-3xl border border-[#1b39f5]/10 bg-white p-12 text-center shadow-[0_20px_44px_-34px_rgba(27,57,245,0.5)]">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-[#1b39f5]/8 text-[#1b39f5]">
          <ShoppingBag className="h-6 w-6" />
        </span>
        <h2 className="mt-4 font-display text-[18px] font-bold text-[#0a1b33]">سبد خرید شما خالی است</h2>
        <p className="mt-2 text-[12.5px] text-slate-500">
          محصول و پلن دلخواه خود را انتخاب کنید تا در این بخش نمایش داده شود.
        </p>
        <Link
          href="/products"
          className="glass-solid mt-5 inline-flex rounded-full px-6 py-3 text-[13px] font-semibold"
        >
          مشاهدهٔ محصولات
        </Link>
      </div>
    )
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <div className="space-y-3">
        {lines.map((line) => (
          <div
            key={`${line.product.id}-${line.plan.id}`}
            className="flex flex-wrap items-center gap-3 rounded-3xl border border-[#1b39f5]/10 bg-white p-4 shadow-[0_18px_40px_-34px_rgba(27,57,245,0.5)] sm:gap-4 sm:p-5"
          >
            <div
              className={`grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-gradient-to-br sm:h-16 sm:w-16 ${line.product.gradient}`}
            >
              <BrandIcon slug={line.product.logo} size={24} color="#ffffff" />
            </div>

            <div className="min-w-0 flex-1 basis-[140px]">
              <Link
                href={`/products/${line.product.slug}`}
                className="block truncate text-[13px] font-bold text-[#0a1b33] transition-colors hover:text-[#1b39f5] sm:text-[13.5px]"
              >
                {line.product.title}
              </Link>
              <p className="mt-1 truncate text-[11px] text-slate-500 sm:mt-1.5 sm:text-[11.5px]">{line.plan.title}</p>
              <span className="mt-1.5 inline-flex rounded-full bg-[#1b39f5]/8 px-2.5 py-0.5 text-[10px] font-semibold text-[#1b39f5] sm:mt-2 sm:py-1">
                {deliveryLabels[line.plan.delivery]}
              </span>
            </div>

            <div className="glass-plate flex items-center gap-1 rounded-full p-1">
              <button
                type="button"
                aria-label={`افزایش تعداد ${line.product.title}`}
                onClick={() => updateQty(line.product.id, line.plan.id, line.quantity + 1)}
                className="grid h-7 w-7 place-items-center rounded-full transition-colors hover:bg-white/70"
              >
                <Plus className="h-3.5 w-3.5 text-[#1b39f5]" />
              </button>
              <span className="num w-7 text-center text-[12px] font-bold text-[#0a1b33] sm:w-8">
                {num(line.quantity)}
              </span>
              <button
                type="button"
                aria-label={`کاهش تعداد ${line.product.title}`}
                onClick={() => updateQty(line.product.id, line.plan.id, line.quantity - 1)}
                className="grid h-7 w-7 place-items-center rounded-full transition-colors hover:bg-white/70"
              >
                <Minus className="h-3.5 w-3.5 text-[#1b39f5]" />
              </button>
            </div>

            <div className="min-w-[84px] text-left sm:w-28">
              <span className="num text-[13px] font-bold text-[#0a1b33] sm:text-[13.5px]">
                {toman(line.plan.price * line.quantity)}
              </span>
              <span className="block text-[10px] text-slate-400">تومان</span>
            </div>

            <button
              type="button"
              onClick={() => remove(line.product.id, line.plan.id)}
              className="grid h-9 w-9 place-items-center rounded-full text-slate-400 transition-colors hover:bg-red-50 hover:text-[#E56458]"
              aria-label={`حذف ${line.product.title}`}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        ))}

        <div className="rounded-3xl border border-[#1b39f5]/10 bg-white p-4 shadow-[0_18px_40px_-34px_rgba(27,57,245,0.5)] sm:p-5">
          <label className="block text-[12.5px] font-bold text-[#0a1b33]">کد تخفیف</label>
          <div className="mt-3 flex gap-2">
            <input
              value={codeInput}
              onChange={(event) => setCodeInput(event.target.value)}
              placeholder="کد تخفیف (مثلاً ECH20)"
              dir="ltr"
              className="font-latin min-w-0 flex-1 rounded-full border border-[#1b39f5]/12 bg-[#1b39f5]/4 px-3.5 py-2.5 text-right text-[12px] text-[#0a1b33] outline-none transition-all placeholder:text-slate-400 focus:border-[#1b39f5]/45 focus:bg-white focus:shadow-[0_0_0_4px_rgba(27,57,245,0.1)] sm:px-4"
            />
            <button
              type="button"
              onClick={() => void handleApplyDiscount()}
              disabled={checkingCode}
              className="glass-solid shrink-0 rounded-full px-4 text-[12px] font-semibold disabled:opacity-60 sm:px-6"
            >
              {checkingCode ? "بررسی…" : "اعمال"}
            </button>
            {appliedDiscount ? (
              <button
                type="button"
                aria-label="حذف کد تخفیف"
                onClick={() => {
                  applyDiscount(null)
                  setCodeInput("")
                }}
                className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-500 hover:bg-red-50 hover:text-[#A8382C]"
              >
                <X className="h-4 w-4" />
              </button>
            ) : null}
          </div>
          {appliedOk && !notice ? (
            <p className="mt-2.5 text-[11.5px] font-semibold text-[#2F7A50]">
              کد {priced?.discountCode} اعمال شد؛ {toman(discount)} تومان تخفیف.
            </p>
          ) : null}
          {notice ? (
            <p className="mt-2.5 text-[11.5px] font-semibold text-[#A8382C]">{notice.text}</p>
          ) : null}
          {priceError ? (
            <p className="mt-2.5 text-[11.5px] font-semibold text-[#A8382C]">{priceError}</p>
          ) : null}
        </div>
      </div>

      <aside className="h-fit rounded-3xl border border-[#1b39f5]/10 bg-white p-6 shadow-[0_20px_44px_-34px_rgba(27,57,245,0.5)] lg:sticky lg:top-24">
        <h2 className="flex items-center gap-2.5 text-[14px] font-bold text-[#0a1b33]">
          <span className="h-4 w-1.5 rounded-full bg-[#1b39f5]" aria-hidden />
          خلاصهٔ سفارش
        </h2>
        <dl className="mt-4 space-y-3 text-[12.5px]">
          <Row label="جمع محصولات" value={`${toman(subtotal)} تومان`} />
          <Row label="تخفیف" value={`${toman(discount)} تومان`} accent />
          <Row label="کارمزد" value={`${num(0)} تومان`} />
        </dl>
        <div className="mt-5 flex items-center justify-between border-t border-[#1b39f5]/10 pt-4">
          <span className="text-[12.5px] font-bold text-[#0a1b33]">مبلغ نهایی</span>
          <span className="text-[17px] font-bold text-[#0a1b33]">
            <span className="num">{toman(total)}</span>
            <span className="mr-1 text-[11px] font-medium text-slate-500">تومان</span>
          </span>
        </div>
        <Link
          href={user ? "/checkout" : "/login?next=/checkout"}
          className="glass-solid mt-5 block rounded-full py-3.5 text-center text-[13px] font-semibold"
        >
          {user ? "ادامهٔ فرایند خرید" : "ورود و ادامهٔ خرید"}
        </Link>
        <Link
          href="/products"
          className="glass-plate glass-plate-hover mt-3 block rounded-full py-3 text-center text-[12px] font-semibold text-[#1b39f5]"
        >
          ادامهٔ خرید
        </Link>
      </aside>
    </div>
  )
}

function Row({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <dt className="text-slate-500">{label}</dt>
      <dd className={accent ? "num font-semibold text-[#46A171]" : "num text-[#0a1b33]"}>{value}</dd>
    </div>
  )
}
