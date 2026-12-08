import type { Session, User } from "@supabase/supabase-js"
import { getSupabaseBrowserClient, handleDbError } from "@/lib/supabase/client"
import {
  categories as defaultCategories,
  posts as defaultPosts,
  products as defaultProducts,
  siteContent,
} from "@/lib/data"
import type { Category, DeliveryMethod, OrderStatus, Post, Product, TicketStatus } from "@/lib/types"

/**
 * Postgres-backed repository. Replaces the previous Firestore one 1:1.
 * Money-bearing writes (orders, payments, wallet credits) happen exclusively
 * inside SECURITY DEFINER functions (see supabase/migrations/0001_*.sql),
 * never through direct table writes from the browser.
 */

export type AppUser = {
  id: string
  /** Alias of `id`, kept because the previous Firebase user object exposed `uid`. */
  uid: string
  email: string | null
  displayName: string | null
  emailVerified: boolean
}

export type UserPublicProfile = {
  uid: string
  displayName: string
  plan: string
  walletBalance: number
  favorites: string[]
}

export type UserPrivateProfile = {
  uid: string
  email: string
  phone?: string
  nationalId?: string
}

export type DbOrder = {
  id: string
  orderNumber: string
  userId: string
  customerName: string
  customerEmail: string
  customerPhone?: string
  productId: string
  productTitle: string
  planId: string
  planTitle: string
  delivery: DeliveryMethod
  quantity: number
  unitPrice: number
  subtotal: number
  discountAmount: number
  discountCode?: string
  amount: number
  paymentMethod: "gateway" | "wallet"
  status: OrderStatus
  checkoutGroup: string
  deliveryNote?: string
  deliveryCredentialsText?: string
  createdAt: string
}

/** @deprecated use DbOrder — kept so older imports keep compiling */
export type FirestoreOrder = DbOrder

export type DbInventoryItem = {
  id: string
  productId: string
  productTitle: string
  planId: string
  planTitle: string
  deliveryType: DeliveryMethod
  credentialValue: string
  status: "available" | "reserved" | "delivered"
  assignedOrderId?: string
  createdAt: string
}

export type DbDiscount = {
  code: string
  type: "percent" | "fixed"
  value: number
  limit: number
  used: number
  minOrder: number
  expiresAt?: string
  firstPurchaseOnly?: boolean
  isActive: boolean
}

export type DbTicket = {
  id: string
  userId: string
  userName: string
  subject: string
  department: "پشتیبانی فنی" | "مالی و پرداخت" | "پیش از خرید"
  status: TicketStatus
  priority: "کم" | "متوسط" | "زیاد"
  orderId?: string
  updatedAt: string
}

export type DbTicketMessage = {
  id: string
  ticketId: string
  ticketOwnerId: string
  senderId: string
  senderRole: "user" | "support"
  body: string
  createdAt: string
}

export type DbWalletTx = {
  id: string
  userId: string
  type: string
  amount: number
  status: "success" | "failed" | "pending"
  note?: string
  createdAt: string
}

export type DbNotification = {
  id: string
  userId: string
  title: string
  body: string
  unread: boolean
  createdAt: string
}

export type DbProductRequest = {
  id: string
  userId?: string
  category: string
  productName: string
  plan?: string
  name: string
  contact: string
  note?: string
  status: "new" | "reviewed" | "fulfilled"
  createdAt: string
}

export type DbContactMessage = {
  id: string
  name: string
  phone?: string
  email?: string
  subject: string
  message: string
  status: "new" | "replied"
  createdAt: string
}

/* -------------------------------------------------------------------------- */
/*  Back-compat aliases                                                        */
/*  The admin/dashboard UI was written against the old Firestore type names.   */
/*  They are aliases (not copies) so a single source of truth stays.           */
/* -------------------------------------------------------------------------- */

export type FirestoreInventoryItem = DbInventoryItem
export type FirestoreDiscount = DbDiscount
export type FirestoreTicket = DbTicket
export type FirestoreTicketMessage = DbTicketMessage
export type FirestoreWalletTx = DbWalletTx
export type FirestoreNotification = DbNotification
export type FirestoreProductRequest = DbProductRequest
export type FirestoreContactMessage = DbContactMessage

export type SiteSettings = {
  brandNameFa: string
  brandNameEn: string
  tagline: string
  logoMark: string
  heroBadge: string
  heroHeadlineLead: string
  heroHeadlineTail: string
  heroSubheadline: string
  contactPhone: string
  contactEmail: string
  contactTelegram: string
  contactAddress: string
  contactHours: string
  footerAbout: string
  aboutDescription?: string
  maintenanceMode: boolean
}

/** @deprecated use SiteSettings */
export type FirestoreSiteSettings = SiteSettings

/** full ISO timestamp — keeps the time-of-day (previously truncated to YYYY-MM-DD) */
function formatTs(value: unknown): string {
  if (!value) return new Date().toISOString()
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString()
}

function toAppUser(user: User | null): AppUser | null {
  if (!user) return null
  return {
    id: user.id,
    uid: user.id,
    email: user.email ?? null,
    displayName:
      (user.user_metadata?.full_name as string | undefined) ||
      (user.user_metadata?.name as string | undefined) ||
      null,
    emailVerified: Boolean(user.email_confirmed_at || user.confirmed_at),
  }
}

function mapProduct(row: Record<string, unknown>): Product {
  return {
    id: String(row.id),
    slug: String(row.slug),
    title: String(row.title),
    brand: String(row.brand ?? ""),
    logo: String(row.logo ?? ""),
    categorySlug: String(row.category_slug ?? ""),
    excerpt: String(row.excerpt ?? ""),
    description: String(row.description ?? ""),
    badge: row.badge ? String(row.badge) : undefined,
    rating: Number(row.rating ?? 0),
    sold: Number(row.sold ?? 0),
    gradient: String(row.gradient ?? ""),
    plans: (row.plans as Product["plans"]) ?? [],
    features: (row.features as string[]) ?? [],
    faq: (row.faq as Product["faq"]) ?? [],
  }
}

function mapCategory(row: Record<string, unknown>): Category {
  return {
    slug: String(row.slug),
    title: String(row.title),
    description: String(row.description ?? ""),
    icon: String(row.icon ?? ""),
    count: Number(row.count ?? 0),
  }
}

function mapOrder(row: Record<string, unknown>): DbOrder {
  return {
    id: String(row.id),
    orderNumber: String(row.order_number),
    userId: String(row.user_id),
    customerName: String(row.customer_name),
    customerEmail: String(row.customer_email),
    customerPhone: String(row.customer_phone ?? ""),
    productId: String(row.product_id),
    productTitle: String(row.product_title),
    planId: String(row.plan_id),
    planTitle: String(row.plan_title),
    delivery: row.delivery as DeliveryMethod,
    quantity: Number(row.quantity ?? 1),
    unitPrice: Number(row.unit_price ?? 0),
    subtotal: Number(row.subtotal ?? 0),
    discountAmount: Number(row.discount_amount ?? 0),
    discountCode: String(row.discount_code ?? ""),
    amount: Number(row.amount ?? 0),
    paymentMethod: (row.payment_method as "gateway" | "wallet") ?? "gateway",
    status: row.status as OrderStatus,
    checkoutGroup: String(row.checkout_group ?? ""),
    deliveryNote: String(row.delivery_note ?? ""),
    deliveryCredentialsText: String(row.delivery_credentials_text ?? ""),
    createdAt: formatTs(row.created_at),
  }
}

function mapDiscount(row: Record<string, unknown>): DbDiscount {
  return {
    code: String(row.code),
    type: row.type === "fixed" ? "fixed" : "percent",
    value: Number(row.value ?? 0),
    limit: Number(row.usage_limit ?? 0),
    used: Number(row.used ?? 0),
    minOrder: Number(row.min_order ?? 0),
    expiresAt: row.expires_at ? String(row.expires_at) : "",
    firstPurchaseOnly: Boolean(row.first_purchase_only),
    isActive: Boolean(row.is_active),
  }
}

/* -------------------------------------------------------------------------- */
/*  auth                                                                      */
/* -------------------------------------------------------------------------- */

export type AuthSessionBundle = {
  user: AppUser | null
  session: Session | null
}

export async function getCurrentSession(): Promise<AuthSessionBundle> {
  try {
    const { data, error } = await getSupabaseBrowserClient().auth.getSession()
    if (error) throw error
    return { user: toAppUser(data.session?.user ?? null), session: data.session ?? null }
  } catch {
    return { user: null, session: null }
  }
}

export async function signInWithGoogle(passwordRedirectIgnored?: never): Promise<AppUser | null> {
  void passwordRedirectIgnored
  const client = getSupabaseBrowserClient()
  // land on the dedicated callback route so the PKCE code is exchanged
  // server-side-validated and the user is forwarded to `next`
  const nextPath =
    typeof window === "undefined"
      ? "/dashboard"
      : new URLSearchParams(window.location.search).get("next") || "/dashboard"
  const redirectTo =
    typeof window === "undefined"
      ? undefined
      : `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`
  const { error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo, queryParams: { prompt: "select_account" } },
  })
  if (error) throw error
  // full-page redirect: the session lands on return
  return null
}

export async function signOutUser(): Promise<void> {
  const { error } = await getSupabaseBrowserClient().auth.signOut()
  if (error) throw error
}

export async function checkIsAdmin(user: AppUser | AppUser["id"] | null): Promise<boolean> {
  const userId = typeof user === "string" ? user : user?.id ?? null
  if (!userId) return false
  try {
    const { data, error } = await getSupabaseBrowserClient()
      .from("admin_roles")
      .select("user_id")
      .eq("user_id", userId)
      .maybeSingle()
    if (error) throw error
    return Boolean(data)
  } catch (error) {
    handleDbError(error, "select", "admin_roles")
  }
}

/** One-time bootstrap: the first logged-in user can claim admin when no admin exists. */
/** True once any admin exists — used to show the one-time "claim admin" action. */
export async function hasFirstAdmin(): Promise<boolean> {
  try {
    const { data, error } = await getSupabaseBrowserClient().rpc("has_first_admin")
    if (error) return true
    return Boolean(data)
  } catch {
    return true
  }
}

export async function claimFirstAdmin(): Promise<boolean> {
  const { data, error } = await getSupabaseBrowserClient().rpc("claim_first_admin")
  if (error) throw error
  return Boolean(data)
}

/* -------------------------------------------------------------------------- */
/*  profiles                                                                  */
/* -------------------------------------------------------------------------- */

const inFlightProfileSync = new Map<
  string,
  Promise<{ publicProfile: UserPublicProfile; privateProfile: UserPrivateProfile }>
>()

export function ensureUserProfile(user: AppUser): Promise<{
  publicProfile: UserPublicProfile
  privateProfile: UserPrivateProfile
}> {
  const existing = inFlightProfileSync.get(user.id)
  if (existing) return existing
  const task = ensureUserProfileInternal(user).finally(() => inFlightProfileSync.delete(user.id))
  inFlightProfileSync.set(user.id, task)
  return task
}

async function ensureUserProfileInternal(user: AppUser): Promise<{
  publicProfile: UserPublicProfile
  privateProfile: UserPrivateProfile
}> {
  const client = getSupabaseBrowserClient()
  const displayName = (
    user.displayName?.trim() ||
    user.email?.split("@")[0]?.trim() ||
    "کاربر اچ‌شاپ"
  ).slice(0, 100)

  // rows are normally created by the auth trigger; upsert covers migrated/legacy users
  const { error: pubError } = await client
    .from("profiles")
    .upsert(
      { id: user.id, display_name: displayName },
      { onConflict: "id", ignoreDuplicates: true },
    )
  if (pubError && pubError.code !== "23505") handleDbError(pubError, "upsert", "profiles")

  const { error: privError } = await client
    .from("profile_private")
    .upsert(
      { user_id: user.id, email: (user.email ?? "").slice(0, 160) },
      { onConflict: "user_id", ignoreDuplicates: true },
    )
  if (privError && privError.code !== "23505") handleDbError(privError, "upsert", "profile_private")

  const [{ data: pub }, { data: priv }] = await Promise.all([
    client
      .from("profiles")
      .select("id,display_name,plan,wallet_balance,favorites")
      .eq("id", user.id)
      .maybeSingle(),
    client
      .from("profile_private")
      .select("email,phone,national_id")
      .eq("user_id", user.id)
      .maybeSingle(),
  ])

  return {
    publicProfile: {
      uid: user.id,
      displayName: String(pub?.display_name ?? displayName),
      plan: String(pub?.plan ?? "عادی"),
      walletBalance: Number(pub?.wallet_balance ?? 0),
      favorites: Array.isArray(pub?.favorites) ? (pub?.favorites as string[]) : [],
    },
    privateProfile: {
      uid: user.id,
      email: String(priv?.email ?? user.email ?? ""),
      phone: String(priv?.phone ?? ""),
      nationalId: String(priv?.national_id ?? ""),
    },
  }
}

export async function updateUserProfile(
  uid: string,
  payload: { displayName: string; phone: string; nationalId: string },
) {
  const client = getSupabaseBrowserClient()
  const { error: pubError } = await client
    .from("profiles")
    .update({ display_name: payload.displayName.trim().slice(0, 100) })
    .eq("id", uid)
  if (pubError) handleDbError(pubError, "update", "profiles")

  const { error: privError } = await client
    .from("profile_private")
    .update({
      phone: payload.phone.trim().slice(0, 20),
      national_id: payload.nationalId.trim().slice(0, 20),
    })
    .eq("user_id", uid)
  if (privError) handleDbError(privError, "update", "profile_private")
}

export async function toggleUserFavorite(
  uid: string,
  currentFavorites: string[],
  productId: string,
): Promise<string[]> {
  const next = currentFavorites.includes(productId)
    ? currentFavorites.filter((id) => id !== productId)
    : [...currentFavorites, productId].slice(0, 100)
  const { error } = await getSupabaseBrowserClient()
    .from("profiles")
    .update({ favorites: next })
    .eq("id", uid)
  if (error) handleDbError(error, "update", "profiles")
  return next
}

/* -------------------------------------------------------------------------- */
/*  catalog                                                                   */
/* -------------------------------------------------------------------------- */

export async function fetchProducts(
  includeInactive = false,
): Promise<{ items: Product[]; fromDb: boolean }> {
  try {
    let query = getSupabaseBrowserClient().from("products").select("*")
    if (!includeInactive) query = query.eq("is_active", true)
    const { data, error } = await query
    if (error) throw error
    if (!data || data.length === 0) return { items: defaultProducts, fromDb: false }
    return { items: data.map(mapProduct), fromDb: true }
  } catch {
    return { items: defaultProducts, fromDb: false }
  }
}

export async function upsertProduct(product: Product & { isActive?: boolean }) {
  const { error } = await getSupabaseBrowserClient()
    .from("products")
    .upsert(
      {
        id: product.id,
        slug: product.slug,
        title: product.title,
        brand: product.brand,
        logo: product.logo,
        category_slug: product.categorySlug,
        excerpt: product.excerpt,
        description: product.description,
        badge: product.badge ?? null,
        rating: product.rating,
        sold: product.sold,
        gradient: product.gradient,
        plans: product.plans,
        features: product.features,
        faq: product.faq,
        is_active: product.isActive ?? true,
      },
      { onConflict: "id" },
    )
  if (error) handleDbError(error, "upsert", "products")
}

export async function deleteProduct(productId: string) {
  const { error } = await getSupabaseBrowserClient().from("products").delete().eq("id", productId)
  if (error) handleDbError(error, "delete", "products")
}

export async function fetchCategories(
  includeInactive = false,
): Promise<{ items: Category[]; fromDb: boolean }> {
  try {
    let query = getSupabaseBrowserClient()
      .from("categories")
      .select("slug,title,description,icon,count")
      .order("sort_order")
    if (!includeInactive) query = query.eq("is_active", true)
    const { data, error } = await query
    if (error) throw error
    if (!data || data.length === 0) return { items: defaultCategories, fromDb: false }
    return { items: data.map(mapCategory), fromDb: true }
  } catch {
    return { items: defaultCategories, fromDb: false }
  }
}

export async function upsertCategory(category: Category & { isActive?: boolean; order?: number }) {
  const { error } = await getSupabaseBrowserClient().from("categories").upsert(
    {
      slug: category.slug,
      title: category.title,
      description: category.description,
      icon: category.icon,
      count: category.count,
      sort_order: category.order ?? 1,
      is_active: category.isActive ?? true,
    },
    { onConflict: "slug" },
  )
  if (error) handleDbError(error, "upsert", "categories")
}

export async function deleteCategory(slug: string) {
  const { error } = await getSupabaseBrowserClient().from("categories").delete().eq("slug", slug)
  if (error) handleDbError(error, "delete", "categories")
}

export async function fetchPosts(
  includeDrafts = false,
): Promise<{ items: Post[]; fromDb: boolean }> {
  try {
    let query = getSupabaseBrowserClient().from("posts").select("*")
    if (!includeDrafts) query = query.eq("is_published", true)
    const { data, error } = await query
    if (error) throw error
    if (!data || data.length === 0) return { items: defaultPosts, fromDb: false }
    return {
      items: data.map((row) => ({
        slug: String(row.slug),
        title: String(row.title),
        excerpt: String(row.excerpt ?? ""),
        body: String(row.body ?? ""),
        category: String(row.category ?? ""),
        author: String(row.author ?? ""),
        readMinutes: Number(row.read_minutes ?? 3),
        publishedAt: String(row.published_at ?? ""),
        cover: String(row.cover ?? ""),
      })),
      fromDb: true,
    }
  } catch {
    return { items: defaultPosts, fromDb: false }
  }
}

export async function upsertPost(post: Post & { isPublished?: boolean }) {
  const { error } = await getSupabaseBrowserClient().from("posts").upsert(
    {
      slug: post.slug,
      title: post.title,
      excerpt: post.excerpt,
      body: post.body,
      category: post.category,
      author: post.author,
      read_minutes: post.readMinutes,
      published_at: post.publishedAt,
      cover: post.cover,
      is_published: post.isPublished ?? true,
    },
    { onConflict: "slug" },
  )
  if (error) handleDbError(error, "upsert", "posts")
}

export async function deletePost(slug: string) {
  const { error } = await getSupabaseBrowserClient().from("posts").delete().eq("slug", slug)
  if (error) handleDbError(error, "delete", "posts")
}

/* -------------------------------------------------------------------------- */
/*  site settings                                                             */
/* -------------------------------------------------------------------------- */

const DEFAULT_SETTINGS: SiteSettings = {
  brandNameFa: siteContent.brand.nameFa,
  brandNameEn: siteContent.brand.nameEn,
  tagline: siteContent.brand.tagline,
  logoMark: siteContent.brand.logoMark,
  heroBadge: siteContent.hero.badge,
  heroHeadlineLead: siteContent.hero.headlineLead,
  heroHeadlineTail: siteContent.hero.headlineTail,
  heroSubheadline: siteContent.hero.subheadline,
  contactPhone: siteContent.contact.phone,
  contactEmail: siteContent.contact.email,
  contactTelegram: siteContent.contact.telegram,
  contactAddress: siteContent.contact.address,
  contactHours: siteContent.contact.hours,
  footerAbout: siteContent.footer.about,
  aboutDescription: siteContent.about.description,
  maintenanceMode: false,
}

export async function fetchSiteSettings(): Promise<{
  data: SiteSettings
  fromDb: boolean
}> {
  try {
    const { data, error } = await getSupabaseBrowserClient()
      .from("site_settings")
      .select("*")
      .eq("id", "main")
      .maybeSingle()
    if (error) throw error
    if (!data) return { data: DEFAULT_SETTINGS, fromDb: false }
    return {
      data: {
        brandNameFa: String(data.brand_name_fa ?? DEFAULT_SETTINGS.brandNameFa),
        brandNameEn: String(data.brand_name_en ?? DEFAULT_SETTINGS.brandNameEn),
        tagline: String(data.tagline ?? DEFAULT_SETTINGS.tagline),
        logoMark: String(data.logo_mark ?? DEFAULT_SETTINGS.logoMark),
        heroBadge: String(data.hero_badge ?? DEFAULT_SETTINGS.heroBadge),
        heroHeadlineLead: String(data.hero_headline_lead ?? DEFAULT_SETTINGS.heroHeadlineLead),
        heroHeadlineTail: String(data.hero_headline_tail ?? DEFAULT_SETTINGS.heroHeadlineTail),
        heroSubheadline: String(data.hero_subheadline ?? DEFAULT_SETTINGS.heroSubheadline),
        contactPhone: String(data.contact_phone ?? DEFAULT_SETTINGS.contactPhone),
        contactEmail: String(data.contact_email ?? DEFAULT_SETTINGS.contactEmail),
        contactTelegram: String(data.contact_telegram ?? DEFAULT_SETTINGS.contactTelegram),
        contactAddress: String(data.contact_address ?? DEFAULT_SETTINGS.contactAddress),
        contactHours: String(data.contact_hours ?? DEFAULT_SETTINGS.contactHours),
        footerAbout: String(data.footer_about ?? DEFAULT_SETTINGS.footerAbout),
        aboutDescription: String(data.about_description || DEFAULT_SETTINGS.aboutDescription),
        maintenanceMode: Boolean(data.maintenance_mode),
      },
      fromDb: true,
    }
  } catch {
    return { data: DEFAULT_SETTINGS, fromDb: false }
  }
}

export async function updateSiteSettings(settings: SiteSettings) {
  const { error } = await getSupabaseBrowserClient()
    .from("site_settings")
    .upsert(
      {
        id: "main",
        brand_name_fa: settings.brandNameFa,
        brand_name_en: settings.brandNameEn,
        tagline: settings.tagline,
        logo_mark: settings.logoMark,
        hero_badge: settings.heroBadge,
        hero_headline_lead: settings.heroHeadlineLead,
        hero_headline_tail: settings.heroHeadlineTail,
        hero_subheadline: settings.heroSubheadline,
        contact_phone: settings.contactPhone,
        contact_email: settings.contactEmail,
        contact_telegram: settings.contactTelegram,
        contact_address: settings.contactAddress,
        contact_hours: settings.contactHours,
        footer_about: settings.footerAbout,
        about_description: settings.aboutDescription ?? "",
        maintenance_mode: settings.maintenanceMode,
      },
      { onConflict: "id" },
    )
  if (error) handleDbError(error, "upsert", "site_settings")
}

/* -------------------------------------------------------------------------- */
/*  discounts                                                                 */
/* -------------------------------------------------------------------------- */

export async function fetchDiscounts(): Promise<DbDiscount[]> {
  const { data, error } = await getSupabaseBrowserClient()
    .from("discounts")
    .select("*")
    .order("code")
  if (error) handleDbError(error, "select", "discounts")
  return (data ?? []).map(mapDiscount)
}

export async function upsertDiscount(discount: DbDiscount) {
  const code = discount.code.trim().toUpperCase()
  const { error } = await getSupabaseBrowserClient().from("discounts").upsert(
    {
      code,
      type: discount.type,
      value: Math.max(0, Math.round(discount.value)),
      usage_limit: Math.max(0, Math.round(discount.limit)),
      used: Math.max(0, Math.round(discount.used)),
      min_order: Math.max(0, Math.round(discount.minOrder)),
      expires_at: discount.expiresAt ? discount.expiresAt : null,
      first_purchase_only: Boolean(discount.firstPurchaseOnly),
      is_active: discount.isActive,
    },
    { onConflict: "code" },
  )
  if (error) handleDbError(error, "upsert", "discounts")
}

export async function deleteDiscount(code: string) {
  const { error } = await getSupabaseBrowserClient()
    .from("discounts")
    .delete()
    .eq("code", code.trim().toUpperCase())
  if (error) handleDbError(error, "delete", "discounts")
}

export type DiscountReason =
  | "NOT_FOUND"
  | "INACTIVE"
  | "EXPIRED"
  | "LIMIT_REACHED"
  | "MIN_ORDER"
  | "FIRST_PURCHASE_ONLY"

export type PricedCart = {
  lines: {
    productId: string
    productTitle: string
    planId: string
    planTitle: string
    delivery: DeliveryMethod
    quantity: number
    unitPrice: number
    lineTotal: number
  }[]
  subtotal: number
  discountCode: string
  discountAmount: number
  /** Why a code was rejected: NOT_FOUND | INACTIVE | EXPIRED | LIMIT_REACHED | MIN_ORDER | FIRST_PURCHASE_ONLY */
  discountReason?: DiscountReason | null
  /** `min_order` of the attempted code, so the UI can explain the shortfall */
  discountMinOrder?: number
  total: number
  isFirstPurchase: boolean
}

export type CartItemInput = { productId: string; planId: string; quantity: number }

/**
 * Server-side pricing. The browser never decides what an order costs:
 * prices, discount validity, usage limits and expiry are computed in Postgres.
 */
export async function priceCart(items: CartItemInput[], discountCode?: string): Promise<PricedCart> {
  const { data, error } = await getSupabaseBrowserClient().rpc("price_cart", {
    p_items: items,
    p_discount_code: discountCode && discountCode.trim() ? discountCode.trim().toUpperCase() : null,
  })
  if (error) throw new Error(error.message)
  return data as PricedCart
}

export type CreatedOrders = {
  checkoutGroup: string
  orderIds: string[]
  primaryOrderId: string
  orderNumbers: string[]
  subtotal: number
  discountAmount: number
  discountCode: string
  total: number
}

export async function createOrders(input: {
  items: CartItemInput[]
  customerName: string
  customerEmail: string
  customerPhone?: string
  discountCode?: string
}): Promise<CreatedOrders> {
  if (input.items.length === 0) throw new Error("سبد خرید خالی است.")
  if (!input.customerName.trim()) throw new Error("نام خریدار الزامی است.")
  const email = input.customerEmail.trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("ایمیل خریدار نامعتبر است.")

  const { data, error } = await getSupabaseBrowserClient().rpc("create_orders", {
    p_items: input.items,
    p_customer: {
      name: input.customerName.trim().slice(0, 100),
      email,
      phone: (input.customerPhone ?? "").trim().slice(0, 20),
    },
    p_discount_code:
      input.discountCode && input.discountCode.trim()
        ? input.discountCode.trim().toUpperCase()
        : null,
  })
  if (error) throw new Error(error.message)
  return data as CreatedOrders
}

/* -------------------------------------------------------------------------- */
/*  orders                                                                    */
/* -------------------------------------------------------------------------- */

export async function fetchUserOrders(uid: string): Promise<DbOrder[]> {
  const { data, error } = await getSupabaseBrowserClient()
    .from("orders")
    .select("*")
    .eq("user_id", uid)
    .order("created_at", { ascending: false })
  if (error) handleDbError(error, "select", "orders")
  return (data ?? []).map(mapOrder)
}

/** Admin listing with explicit pagination — never loads the whole table. */
export async function fetchAllOrders(options?: { limit?: number; offset?: number }): Promise<DbOrder[]> {
  const limit = Math.min(Math.max(options?.limit ?? 200, 1), 1000)
  const { data, error } = await getSupabaseBrowserClient()
    .from("orders")
    .select("*")
    .order("created_at", { ascending: false })
    .range(options?.offset ?? 0, (options?.offset ?? 0) + limit - 1)
  if (error) handleDbError(error, "select", "orders")
  return (data ?? []).map(mapOrder)
}

export async function deliverOrderAsAdmin(
  orderId: string,
  payload: { status: OrderStatus; deliveryCredentialsText?: string; deliveryNote?: string },
) {
  const patch: Record<string, unknown> = { status: payload.status }
  if (payload.deliveryCredentialsText !== undefined) {
    patch.delivery_credentials_text = payload.deliveryCredentialsText.slice(0, 2000)
  }
  if (payload.deliveryNote !== undefined) patch.delivery_note = payload.deliveryNote.slice(0, 1000)
  const { error } = await getSupabaseBrowserClient().from("orders").update(patch).eq("id", orderId)
  if (error) handleDbError(error, "update", "orders")
}

/* -------------------------------------------------------------------------- */
/*  inventory                                                                 */
/* -------------------------------------------------------------------------- */

export async function fetchInventoryItems(options?: {
  limit?: number
  offset?: number
}): Promise<DbInventoryItem[]> {
  const limit = Math.min(Math.max(options?.limit ?? 300, 1), 1000)
  const { data, error } = await getSupabaseBrowserClient()
    .from("inventory")
    .select("*")
    .order("created_at", { ascending: false })
    .range(options?.offset ?? 0, (options?.offset ?? 0) + limit - 1)
  if (error) handleDbError(error, "select", "inventory")
  return (data ?? []).map((row) => ({
    id: String(row.id),
    productId: String(row.product_id),
    productTitle: String(row.product_title ?? ""),
    planId: String(row.plan_id),
    planTitle: String(row.plan_title ?? ""),
    deliveryType: row.delivery_type as DeliveryMethod,
    credentialValue: String(row.credential_value),
    status: row.status as DbInventoryItem["status"],
    assignedOrderId: row.assigned_order_id ? String(row.assigned_order_id) : undefined,
    createdAt: formatTs(row.created_at),
  }))
}

export async function addInventoryBulk(input: {
  productId: string
  productTitle: string
  planId: string
  planTitle: string
  deliveryType: DeliveryMethod
  lines: string[]
}): Promise<number> {
  const cleanLines = input.lines
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 200)
  if (cleanLines.length === 0) return 0
  const { error } = await getSupabaseBrowserClient()
    .from("inventory")
    .insert(
      cleanLines.map((value) => ({
        product_id: input.productId,
        product_title: input.productTitle.slice(0, 140),
        plan_id: input.planId,
        plan_title: input.planTitle.slice(0, 120),
        delivery_type: input.deliveryType,
        credential_value: value.slice(0, 1000),
        status: "available" as const,
      })),
    )
  if (error) handleDbError(error, "insert", "inventory")
  return cleanLines.length
}

export async function deleteInventoryItem(itemId: string) {
  const { error } = await getSupabaseBrowserClient().from("inventory").delete().eq("id", itemId)
  if (error) handleDbError(error, "delete", "inventory")
}

/* -------------------------------------------------------------------------- */
/*  tickets                                                                   */
/* -------------------------------------------------------------------------- */

export async function createTicket(input: {
  userId: string
  userName: string
  subject: string
  department: DbTicket["department"]
  priority: DbTicket["priority"]
  body: string
  orderId?: string
}): Promise<string> {
  const subject = input.subject.trim().slice(0, 160)
  const body = input.body.trim().slice(0, 2000)
  if (!subject) throw new Error("موضوع تیکت الزامی است.")
  if (!body) throw new Error("متن تیکت الزامی است.")

  const client = getSupabaseBrowserClient()
  const { data: ticket, error } = await client
    .from("tickets")
    .insert({
      user_id: input.userId,
      user_name: input.userName.trim().slice(0, 100) || "کاربر",
      subject,
      department: input.department,
      priority: input.priority,
      status: "open",
      order_id: input.orderId && input.orderId.length === 36 ? input.orderId : null,
    })
    .select("id")
    .single()
  if (error) handleDbError(error, "insert", "tickets")

  const { error: msgError } = await client.from("ticket_messages").insert({
    ticket_id: ticket.id,
    ticket_owner_id: input.userId,
    sender_id: input.userId,
    sender_role: "user",
    body,
  })
  if (msgError) handleDbError(msgError, "insert", "ticket_messages")
  return String(ticket.id)
}

export async function addTicketMessage(input: {
  ticketId: string
  ticketOwnerId: string
  senderId: string
  senderRole: "user" | "support"
  body: string
  nextStatus?: TicketStatus
}) {
  const client = getSupabaseBrowserClient()
  const { error } = await client.from("ticket_messages").insert({
    ticket_id: input.ticketId,
    ticket_owner_id: input.ticketOwnerId,
    sender_id: input.senderId,
    sender_role: input.senderRole,
    body: input.body.trim().slice(0, 2000),
  })
  if (error) handleDbError(error, "insert", "ticket_messages")

  const { error: ticketError } = await client
    .from("tickets")
    .update({
      status: input.nextStatus ?? (input.senderRole === "support" ? "answered" : "open"),
    })
    .eq("id", input.ticketId)
  if (ticketError) handleDbError(ticketError, "update", "tickets")
}

function mapTicket(row: Record<string, unknown>): DbTicket {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    userName: String(row.user_name ?? ""),
    subject: String(row.subject),
    department: row.department as DbTicket["department"],
    status: row.status as TicketStatus,
    priority: row.priority as DbTicket["priority"],
    orderId: row.order_id ? String(row.order_id) : "",
    updatedAt: formatTs(row.updated_at),
  }
}

export async function fetchUserTickets(uid: string): Promise<DbTicket[]> {
  const { data, error } = await getSupabaseBrowserClient()
    .from("tickets")
    .select("*")
    .eq("user_id", uid)
    .order("updated_at", { ascending: false })
  if (error) handleDbError(error, "select", "tickets")
  return (data ?? []).map(mapTicket)
}

export async function fetchAllTickets(options?: {
  limit?: number
  offset?: number
}): Promise<DbTicket[]> {
  const limit = Math.min(Math.max(options?.limit ?? 200, 1), 1000)
  const { data, error } = await getSupabaseBrowserClient()
    .from("tickets")
    .select("*")
    .order("updated_at", { ascending: false })
    .range(options?.offset ?? 0, (options?.offset ?? 0) + limit - 1)
  if (error) handleDbError(error, "select", "tickets")
  return (data ?? []).map(mapTicket)
}

export async function fetchTicketMessages(
  ticketId: string,
  ticketOwnerId: string,
  isAdmin: boolean,
): Promise<DbTicketMessage[]> {
  void ticketOwnerId
  void isAdmin
  const { data, error } = await getSupabaseBrowserClient()
    .from("ticket_messages")
    .select("*")
    .eq("ticket_id", ticketId)
    .order("created_at")
  if (error) handleDbError(error, "select", "ticket_messages")
  return (data ?? []).map((row) => ({
    id: String(row.id),
    ticketId: String(row.ticket_id),
    ticketOwnerId: String(row.ticket_owner_id),
    senderId: String(row.sender_id),
    senderRole: row.sender_role as "user" | "support",
    body: String(row.body),
    createdAt: formatTs(row.created_at),
  }))
}

export async function updateTicketStatusAsAdmin(ticketId: string, status: TicketStatus) {
  const { error } = await getSupabaseBrowserClient()
    .from("tickets")
    .update({ status })
    .eq("id", ticketId)
  if (error) handleDbError(error, "update", "tickets")
}

/* -------------------------------------------------------------------------- */
/*  wallet & notifications                                                    */
/* -------------------------------------------------------------------------- */

export async function fetchWalletTransactions(uid: string): Promise<DbWalletTx[]> {
  const { data, error } = await getSupabaseBrowserClient()
    .from("wallet_transactions")
    .select("*")
    .eq("user_id", uid)
    .order("created_at", { ascending: false })
    .limit(200)
  if (error) handleDbError(error, "select", "wallet_transactions")
  return (data ?? []).map((row) => ({
    id: String(row.id),
    userId: String(row.user_id),
    type: String(row.type ?? ""),
    amount: Number(row.amount ?? 0),
    status: row.status as DbWalletTx["status"],
    note: String(row.note ?? ""),
    createdAt: formatTs(row.created_at),
  }))
}

/** Atomic, admin-only wallet credit (RPC enforces the admin check and amount sign). */
export async function creditWalletAsAdmin(
  uid: string,
  amount: number,
  note: string,
): Promise<number> {
  const { data, error } = await getSupabaseBrowserClient().rpc("credit_wallet", {
    p_user_id: uid,
    p_amount: Math.round(amount),
    p_note: note.trim().slice(0, 300),
  })
  if (error) throw new Error(error.message)
  return Number(data ?? 0)
}

function mapNotification(row: Record<string, unknown>): DbNotification {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    title: String(row.title),
    body: String(row.body ?? ""),
    unread: Boolean(row.unread),
    createdAt: formatTs(row.created_at),
  }
}

export async function fetchUserNotifications(uid: string): Promise<DbNotification[]> {
  const { data, error } = await getSupabaseBrowserClient()
    .from("notifications")
    .select("*")
    .eq("user_id", uid)
    .order("created_at", { ascending: false })
    .limit(100)
  if (error) handleDbError(error, "select", "notifications")
  return (data ?? []).map(mapNotification)
}

export async function markNotificationRead(uid: string, notificationId: string) {
  const { error } = await getSupabaseBrowserClient()
    .from("notifications")
    .update({ unread: false })
    .eq("id", notificationId)
    .eq("user_id", uid)
  if (error) handleDbError(error, "update", "notifications")
}

export async function markAllNotificationsRead(uid: string, ids: string[]) {
  if (ids.length === 0) return
  const { error } = await getSupabaseBrowserClient()
    .from("notifications")
    .update({ unread: false })
    .eq("user_id", uid)
    .in("id", ids.slice(0, 100))
  if (error) handleDbError(error, "update", "notifications")
}

export async function createNotificationAsAdmin(uid: string, title: string, body: string) {
  const { data, error } = await getSupabaseBrowserClient()
    .from("notifications")
    .insert({
      user_id: uid,
      title: title.trim().slice(0, 160),
      body: body.trim().slice(0, 1000),
      unread: true,
    })
    .select("id")
    .single()
  if (error) handleDbError(error, "insert", "notifications")
  return String(data.id)
}

export async function deleteNotificationAsAdmin(uid: string, notificationId: string) {
  const { error } = await getSupabaseBrowserClient()
    .from("notifications")
    .delete()
    .eq("id", notificationId)
    .eq("user_id", uid)
  if (error) handleDbError(error, "delete", "notifications")
}

export async function sendBroadcastNotificationAsAdmin(
  title: string,
  body: string,
): Promise<number> {
  const users = await fetchAllUsersAsAdmin({ limit: 500 })
  if (users.length === 0) return 0
  const { error } = await getSupabaseBrowserClient()
    .from("notifications")
    .insert(
      users.map((user) => ({
        user_id: user.uid,
        title: title.trim().slice(0, 160),
        body: body.trim().slice(0, 1000),
        unread: true,
      })),
    )
  if (error) handleDbError(error, "insert", "notifications")
  return users.length
}

/* -------------------------------------------------------------------------- */
/*  requests / contact messages                                                */
/* -------------------------------------------------------------------------- */

export async function submitProductRequest(input: {
  userId?: string
  category: string
  productName: string
  plan?: string
  name: string
  contact: string
  note?: string
}): Promise<string> {
  const { data, error } = await getSupabaseBrowserClient()
    .from("product_requests")
    .insert({
      user_id: input.userId ?? null,
      category: input.category.trim().slice(0, 40),
      product_name: input.productName.trim().slice(0, 120),
      plan: (input.plan ?? "").trim().slice(0, 120),
      name: input.name.trim().slice(0, 100),
      contact: input.contact.trim().slice(0, 160),
      note: (input.note ?? "").trim().slice(0, 1000),
      status: "new",
    })
    .select("id")
    .single()
  if (error) handleDbError(error, "insert", "product_requests")
  return String(data.id)
}

export async function fetchProductRequests(): Promise<DbProductRequest[]> {
  const { data, error } = await getSupabaseBrowserClient()
    .from("product_requests")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300)
  if (error) handleDbError(error, "select", "product_requests")
  return (data ?? []).map((row) => ({
    id: String(row.id),
    userId: row.user_id ? String(row.user_id) : "",
    category: String(row.category ?? ""),
    productName: String(row.product_name),
    plan: String(row.plan ?? ""),
    name: String(row.name ?? ""),
    contact: String(row.contact ?? ""),
    note: String(row.note ?? ""),
    status: row.status as DbProductRequest["status"],
    createdAt: formatTs(row.created_at),
  }))
}

export async function updateProductRequestStatus(
  id: string,
  status: DbProductRequest["status"],
) {
  const { error } = await getSupabaseBrowserClient()
    .from("product_requests")
    .update({ status })
    .eq("id", id)
  if (error) handleDbError(error, "update", "product_requests")
}

export async function submitContactMessage(input: {
  name: string
  phone?: string
  email?: string
  subject: string
  message: string
}): Promise<string> {
  const { data, error } = await getSupabaseBrowserClient()
    .from("contact_messages")
    .insert({
      name: input.name.trim().slice(0, 100),
      phone: (input.phone ?? "").trim().slice(0, 30),
      email: (input.email ?? "").trim().slice(0, 160),
      subject: input.subject.trim().slice(0, 140),
      message: input.message.trim().slice(0, 3000),
      status: "new",
    })
    .select("id")
    .single()
  if (error) handleDbError(error, "insert", "contact_messages")
  return String(data.id)
}

export async function fetchContactMessages(): Promise<DbContactMessage[]> {
  const { data, error } = await getSupabaseBrowserClient()
    .from("contact_messages")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300)
  if (error) handleDbError(error, "select", "contact_messages")
  return (data ?? []).map((row) => ({
    id: String(row.id),
    name: String(row.name ?? ""),
    phone: String(row.phone ?? ""),
    email: String(row.email ?? ""),
    subject: String(row.subject ?? ""),
    message: String(row.message ?? ""),
    status: row.status as DbContactMessage["status"],
    createdAt: formatTs(row.created_at),
  }))
}

export async function updateContactMessageStatus(
  id: string,
  status: DbContactMessage["status"],
) {
  const { error } = await getSupabaseBrowserClient()
    .from("contact_messages")
    .update({ status })
    .eq("id", id)
  if (error) handleDbError(error, "update", "contact_messages")
}

/* -------------------------------------------------------------------------- */
/*  users (admin)                                                             */
/* -------------------------------------------------------------------------- */

export async function fetchAllUsersAsAdmin(options?: {
  limit?: number
  offset?: number
}): Promise<UserPublicProfile[]> {
  const limit = Math.min(Math.max(options?.limit ?? 200, 1), 500)
  const { data, error } = await getSupabaseBrowserClient()
    .from("profiles")
    .select("id,display_name,plan,wallet_balance,favorites")
    .order("created_at", { ascending: false })
    .range(options?.offset ?? 0, (options?.offset ?? 0) + limit - 1)
  if (error) handleDbError(error, "select", "profiles")
  return (data ?? []).map((row) => ({
    uid: String(row.id),
    displayName: String(row.display_name ?? ""),
    plan: String(row.plan ?? ""),
    walletBalance: Number(row.wallet_balance ?? 0),
    favorites: Array.isArray(row.favorites) ? (row.favorites as string[]) : [],
  }))
}

export async function updateUserPlanAsAdmin(uid: string, plan: string) {
  const { data, error } = await getSupabaseBrowserClient().rpc("admin_update_user_plan", {
    p_user_id: uid,
    p_plan: plan.trim().slice(0, 40) || "عادی",
  })
  if (error) handleDbError(error, "rpc", "admin_update_user_plan")
  if (!data) throw new Error("کاربر موردنظر پیدا نشد.")
}

export async function checkCatalogSeeded(): Promise<boolean> {
  const { count, error } = await getSupabaseBrowserClient()
    .from("products")
    .select("id", { count: "exact", head: true })
    .eq("is_active", true)
  if (error) return false
  return (count ?? 0) > 0
}

export function getSessionEmail(session: Session | null): string {
  return session?.user?.email ?? ""
}

/* -------------------------------------------------------------------------- */
/*  passwordless email sign-in (magic link) — no OAuth app required            */
/* -------------------------------------------------------------------------- */

export async function sendMagicLink(email: string, nextPath = "/dashboard"): Promise<void> {
  const clean = email.trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean)) {
    throw new Error("ایمیل وارد شده معتبر نیست.")
  }
  const origin = typeof window === "undefined" ? "" : window.location.origin
  const safeNext = nextPath.startsWith("/") && !nextPath.startsWith("//") ? nextPath : "/dashboard"
  const { error } = await getSupabaseBrowserClient().auth.signInWithOtp({
    email: clean,
    options: {
      emailRedirectTo: `${origin}/auth/callback?next=${encodeURIComponent(safeNext)}`,
      shouldCreateUser: true,
    },
  })
  if (error) throw new Error(error.message)
}
