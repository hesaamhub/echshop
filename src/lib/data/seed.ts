"use server"

import { getSupabaseAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/admin"
import {
  categories as defaultCategories,
  posts as defaultPosts,
  products as defaultProducts,
  siteContent,
} from "@/lib/data"

/**
 * Catalog bootstrap for the admin panel.
 *
 * The authoritative data lives in `supabase/migrations/0002_seed_catalog.sql`
 * and is applied at deploy time. This action re-applies the same rows
 * idempotently (`on conflict do nothing`), which is useful for a fresh project
 * where migrations were applied before the default catalog was final.
 *
 * It requires the service-role key; it is a no-op report otherwise.
 */

type SeedSummary = {
  categories: number
  products: number
  posts: number
  discounts: number
  settings: boolean
  skipped?: string
}

export async function seedInitialDatabase(): Promise<SeedSummary> {
  const empty: SeedSummary = {
    categories: 0,
    products: 0,
    posts: 0,
    discounts: 0,
    settings: false,
  }

  if (!isSupabaseAdminConfigured()) {
    return { ...empty, skipped: "SUPABASE_SERVICE_ROLE_KEY تنظیم نشده است." }
  }

  const admin = getSupabaseAdminClient()

  const categoryRows = defaultCategories.map((category, index) => ({
    slug: category.slug,
    title: category.title,
    description: category.description ?? "",
    icon: category.icon ?? "Sparkles",
    count: defaultProducts.filter((p) => p.categorySlug === category.slug).length,
    sort_order: index + 1,
    is_active: true,
  }))

  const productRows = defaultProducts.map((product) => ({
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
    faq: product.faq ?? [],
    is_active: true,
  }))

  const postRows = defaultPosts.map((post) => ({
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt,
    body: post.body,
    category: post.category,
    author: post.author,
    read_minutes: post.readMinutes,
    published_at: post.publishedAt,
    cover: post.cover,
    is_published: true,
  }))

  const { error: catError } = await admin
    .from("categories")
    .upsert(categoryRows, { onConflict: "slug", ignoreDuplicates: true })
  if (catError) throw new Error(catError.message)

  const { error: prodError } = await admin
    .from("products")
    .upsert(productRows, { onConflict: "id", ignoreDuplicates: true })
  if (prodError) throw new Error(prodError.message)

  const { error: postError } = await admin
    .from("posts")
    .upsert(postRows, { onConflict: "slug", ignoreDuplicates: true })
  if (postError) throw new Error(postError.message)

  const { error: settingsError } = await admin.from("site_settings").upsert(
    {
      id: "main",
      brand_name_fa: siteContent.brand.nameFa,
      brand_name_en: siteContent.brand.nameEn,
      tagline: siteContent.brand.tagline,
      logo_mark: siteContent.brand.logoMark,
      hero_badge: siteContent.hero.badge,
      hero_headline_lead: siteContent.hero.headlineLead,
      hero_headline_tail: siteContent.hero.headlineTail,
      hero_subheadline: siteContent.hero.subheadline,
      contact_phone: siteContent.contact.phone,
      contact_email: siteContent.contact.email,
      contact_telegram: siteContent.contact.telegram,
      contact_address: siteContent.contact.address,
      contact_hours: siteContent.contact.hours,
      footer_about: siteContent.footer.about,
      about_description: siteContent.about.description,
      maintenance_mode: false,
    },
    { onConflict: "id", ignoreDuplicates: true },
  )
  if (settingsError) throw new Error(settingsError.message)

  const { error: discountError } = await admin.from("discounts").upsert(
    [
      {
        code: "ECH20",
        type: "percent",
        value: 20,
        usage_limit: 500,
        used: 0,
        min_order: 200000,
        expires_at: "2027-03-20",
        first_purchase_only: false,
        is_active: true,
      },
      {
        code: "WELCOME",
        type: "fixed",
        value: 50000,
        usage_limit: 1000,
        used: 0,
        min_order: 100000,
        expires_at: null,
        first_purchase_only: true,
        is_active: true,
      },
    ],
    { onConflict: "code", ignoreDuplicates: true },
  )
  if (discountError) throw new Error(discountError.message)

  return {
    categories: categoryRows.length,
    products: productRows.length,
    posts: postRows.length,
    discounts: 2,
    settings: true,
  }
}
