# اچ‌شاپ — echshop

فروشگاه اکانت و لایسنس دیجیتال، کاملاً فارسی و راست‌چین (RTL).

## تکنولوژی

- **Next.js 15** (App Router) + **React 19** + **TypeScript**
- **Tailwind CSS v4** و **Motion** برای انیمیشن
- **Supabase** برای احراز هویت، دیتابیس Postgres و قوانین RLS (بدون Firebase)
- فونت **Vazirmatn** برای فارسی و **Sora** برای اعداد و متن لاتین

## اجرای محلی

```bash
npm install
cp .env.example .env.local   # مقادیر Supabase و درگاه را پر کنید
npm run dev
```

سپس نشانی `http://localhost:3000` را باز کنید.

اسکریپت‌های کمکی:

| دستور | کار |
| --- | --- |
| `npm run dev` | اجرای محلی |
| `npm run typecheck` | بررسی تایپ‌ها |
| `npm run lint` | ESLint |
| `npm test` | تست‌های واحد (node:test) |
| `npm run verify` | typecheck + تست |
| `npm run build` | بیلد پروداکشن |

## دیتابیس و امنیت

کل دیتابیس در `supabase/migrations/` تعریف شده و با Supabase CLI یا SQL Editor روی پروژه اعمال می‌شود:

| فایل | محتوا |
| --- | --- |
| `0001_initial_schema.sql` | ۲۰ جدول، RLS، و توابع `app.*` |
| `0002_seed_catalog.sql` | کاتالوگ اولیه (۳۲ محصول، ۹ دسته، ۴ مقاله، تنظیمات، کدهای تخفیف) |
| `0003_public_rpc_and_hardening.sql` | wrapperهای `public.*` برای RPC، سخت‌سازی ویو، حذف `app_probe` |
| `0004_inventory_reservation.sql` | رزرو اتمیک موجودی هنگام ثبت سفارش |
| `0005_fulfilment_reserved_inventory.sql` | تحویل از موجودی رزروشده و شمارش یک‌بارهٔ تخفیف |
| `0006_discount_reasons.sql` | دلیل رد کد تخفیف (`discountReason`) |
| `0007_public_insert_hardening.sql` | محدودیت طول و اعتبار ایمیل برای فرم‌های عمومی |
| `0008_has_first_admin.sql` | بررسی وجود مدیر برای راه‌اندازی اولیه |
| `0009_schedule_stale_reservations.sql` | زمان‌بندی آزادسازی رزروهای منقضی با pg_cron |
| `0010_security_and_payment_fixes.sql` | ساخت اتمیک مدیر اول، حفاظت از موجودی کیف پول، تأیید مبلغ/توکن و تحویل همهٔ واحدهای انبار |

قواعد امنیتی کلیدی:

- قیمت، تخفیف و موجودی فقط سمت سرور محاسبه می‌شوند (`app.price_cart`, `app.create_orders`). مرورگر هیچ مبلغی ارسال نمی‌کند.
- پرداخت با `app.mark_payment_paid` و ایندکس یکتای `payment_events.event_id` به‌صورت idempotent ثبت می‌شود؛ هم callback و هم webhook همین مسیر را صدا می‌زنند.
- RLS روی تمام ۲۰ جدول فعال است؛ `orders` و `payment_intents` هیچ مسیر INSERT/UPDATE از سمت کاربر ندارند.
- محدودیت نرخ با `app.consume_rate_limit` روی ساخت سفارش، ساخت پرداخت و چت هوش مصنوعی اعمال می‌شود.
- خروجی HTML کاربر با allow-list + DOMPurify پاک می‌شود و JSON-LD با `serializeJsonLd` ایمن می‌شود.

### ساختار توابع دیتابیس

| تابع | نقش |
| --- | --- |
| `public.price_cart(items, code, user)` | محاسبهٔ قیمت و اعتبار کد تخفیف |
| `public.create_orders(items, customer, code)` | ثبت سفارش‌های سبد + رزرو موجودی |
| `public.mark_payment_paid(...)` | تایید پرداخت، تحویل، اعلان (فقط service role) |
| `public.credit_wallet(user, amount, note)` | شارژ کیف پول (فقط ادمین) |
| `public.claim_first_admin()` | تبدیل اولین کاربر به ادمین |
| `public.has_first_admin()` | آیا ادمینی ثبت شده است (برای دکمهٔ یک‌بارهٔ فعال‌سازی مدیر) |
| `app.claim_first_admin()` | ثبت اتمیک اولین مدیر فقط برای کاربر احراز هویت‌شده |
| `public.admin_update_user_plan(user, plan)` | تغییر پلن فقط برای مدیر؛ کیف پول از نوشتن مستقیم محافظت می‌شود |
| `public.consume_rate_limit(...)` | محدودیت نرخ مشترک بین نمونه‌ها |

برای فهرست کارهای باقی‌مانده (کلید درگاه، دامنه، SMTP، ادمین اول) فایل [`docs/launch-checklist.md`](docs/launch-checklist.md) را ببینید.

## دیپلوی

**Supabase:** پروژه را بسازید و مایگریشن‌ها را به‌ترتیب اعمال کنید؛ سپس در `Authentication → URL Configuration` مقدار *Site URL* و *Redirect URLs* را روی دامنهٔ سایت (و `http://localhost:3000/auth/callback` برای توسعه) تنظیم کنید.

ورود پیش‌فرض با **لینک ایمیل (magic link)** کار می‌کند و به هیچ provider بیرونی نیاز ندارد. اگر ورود با گوگل را هم می‌خواهید، provider گوگل را در `Authentication → Providers` فعال کنید؛ دکمهٔ آن از قبل در صفحهٔ ورود هست.

**پاک‌سازی خودکار رزروها:** با فعال‌کردن `pg_cron` و ثبت یک job می‌توانید آزادسازی رزروهای منقضی را کاملاً داخل دیتابیس اجرا کنید (نیازی به cron در Vercel نیست):

```sql
create extension if not exists pg_cron with schema extensions;
select cron.schedule('release-stale-reservations', '*/10 * * * *', $$select app.release_stale_reservations();$$);
```

**Vercel:** متغیرهای `.env.example` را در Project Settings → Environment Variables وارد کنید و دیپلوی کنید. مسیر بازگشت درگاه پرداخت به‌صورت خودکار از `APP_URL` ساخته می‌شود.

پس از اولین ورود، با فراخوانی `public.claim_first_admin()` (یا `POST` از پنل) اولین کاربر ادمین می‌شود؛ ادمین‌های بعدی در جدول `admin_roles` ثبت می‌شوند.

## ساختار صفحه‌ها

### فروشگاه

| مسیر | توضیح |
| --- | --- |
| `/` | صفحهٔ اصلی با هیروی متحرک، نوار لوگوی برندها، محصولات و مزیت‌ها |
| `/products` | فهرست محصولات با فیلتر |
| `/products/[slug]` | صفحهٔ اختصاصی محصول، انتخاب پلن و پرسش‌های متداول |
| `/category/[slug]` | محصولات هر دسته‌بندی |
| `/cart` و `/checkout` | سبد خرید و تسویه |
| `/blog` و `/blog/[slug]` | بلاگ |
| `/about` و `/contact` | درباره ما و تماس با ما |
| `/login` | ورود و ثبت‌نام |
| ۴۰۴ | صفحهٔ خطای اختصاصی |

### پنل کاربری (`/dashboard`)

پیشخوان، سفارش‌ها و تحویل، کیف پول، تیکت‌ها، اطلاع‌رسانی، علاقه‌مندی‌ها، پروفایل و امنیت.

### پنل مدیریت (`/admin`)

داشبورد، محصولات و پلن‌ها، انبار و تحویل، دسته‌بندی، سفارش‌ها، کاربران، تیکت‌ها، کدهای تخفیف، مدیریت محتوا و تصاویر، بلاگ، اطلاع‌رسانی، گزارش‌ها و تنظیمات.

## روش‌های تحویل

هر پلن می‌تواند روش تحویل جداگانه داشته باشد:

- تحویل دستی توسط پشتیبانی
- تحویل فوری از انبار
- تحویل خودکار از API تامین‌کننده
- ارتقای اکانت شخصی کاربر
- ارسال گیفت‌کد / لایسنس
- تحویل زمان‌بندی‌شده

## وضعیت فعلی

- کاتالوگ، کاربران، سفارش‌ها، تیکت‌ها، کیف پول و تنظیمات روی Supabase (Postgres + RLS) ذخیره می‌شوند؛ `src/lib/data.ts` فقط به‌عنوان دادهٔ پیش‌فرض/فالبک بیلد استفاده می‌شود.
- پرداخت آنلاین با درگاه تتراپی پیاده‌سازی شده است؛ برای فعال‌سازی، `TETRAPAY_API_KEY` و `TETRAPAY_WEBHOOK_SECRET` را تنظیم کنید و آدرس `https://<domain>/api/payments/tetrapay/webhook` را در پنل درگاه ثبت کنید.
- بدون درگاه، سفارش با وضعیت «در انتظار پرداخت» ثبت می‌شود و ادمین می‌تواند آن را دستی تایید/تحویل دهد.
