import { NextRequest, NextResponse } from "next/server"
import { createServerClient } from "@supabase/ssr"
import { cookies } from "next/headers"
import { resolveAppOrigin } from "@/lib/payments/sessionSecurity"

/**
 * OAuth / magic-link landing route.
 *
 * Supabase (PKCE) sends the browser here with `?code=...`. We exchange the code
 * for a session and write the auth cookies, then forward to a *relative* path
 * only — never to an absolute URL from the query, which would be an open redirect.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const code = url.searchParams.get("code")
  const rawNext = url.searchParams.get("next") || "/dashboard"
  const next = rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "/dashboard"
  const origin = resolveAppOrigin(request)

  if (!code) {
    return NextResponse.redirect(new URL("/login?error=missing_code", origin), 303)
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim()
  if (!supabaseUrl || !anonKey) {
    return NextResponse.redirect(new URL("/login?error=db_not_configured", origin), 303)
  }

  const cookieStore = await cookies()
  const response = NextResponse.redirect(new URL(next, origin), 303)

  const supabase = createServerClient(supabaseUrl, anonKey, {
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (cookiesToSet) => {
        cookiesToSet.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, options)
        })
      },
    },
  })

  const { error } = await supabase.auth.exchangeCodeForSession(code)
  if (error) {
    console.warn("[auth/callback] exchange failed:", error.message)
    return NextResponse.redirect(new URL("/login?error=exchange_failed", origin), 303)
  }

  return response
}
