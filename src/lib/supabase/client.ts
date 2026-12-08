import { createClient, type SupabaseClient } from "@supabase/supabase-js"

const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim()

export const isSupabaseConfigured = Boolean(url && anonKey)

let browserClient: SupabaseClient | null = null

/**
 * Browser-side Supabase client (anon key + RLS).
 * Every table it can touch is protected by Row Level Security — see supabase/migrations.
 */
export function getSupabaseBrowserClient(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error(
      "SUPABASE_NOT_CONFIGURED: NEXT_PUBLIC_SUPABASE_URL و NEXT_PUBLIC_SUPABASE_ANON_KEY را تنظیم کنید.",
    )
  }
  if (!browserClient) {
    browserClient = createClient(url as string, anonKey as string, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: "pkce",
      },
    })
  }
  return browserClient
}

export const supabase = new Proxy({} as SupabaseClient, {
  get(_target, prop) {
    const client = getSupabaseBrowserClient() as unknown as Record<string | symbol, unknown>
    const value = client[prop]
    return typeof value === "function" ? value.bind(client) : value
  },
})

export type DbErrorInfo = {
  error: string
  operation: string
  table: string | null
  userId?: string | null
  email?: string | null
}

export function describeDbError(
  error: unknown,
  operation: string,
  table: string | null,
): DbErrorInfo {
  const message =
    error && typeof error === "object" && "message" in error
      ? String((error as { message: unknown }).message)
      : String(error)
  return { error: message, operation, table }
}

export function handleDbError(error: unknown, operation: string, table: string | null): never {
  const info = describeDbError(error, operation, table)
  console.error("Supabase error:", JSON.stringify(info))
  throw new Error(JSON.stringify(info))
}
