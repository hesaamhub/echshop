import type { NextRequest } from "next/server"
import { getSupabaseAdminClient, isSupabaseAdminConfigured } from "@/lib/supabase/admin"

export type RateLimitOptions = {
  limit: number
  windowSeconds: number
}

function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for")
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim()
    if (first) return first
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown"
}

/**
 * Fixed-window rate limiting backed by Postgres (`app.consume_rate_limit`).
 * Works across serverless instances, unlike an in-memory Map.
 * Fail-open only when the database itself is unreachable, so a DB outage
 * does not take checkout down with it.
 */
export async function checkRateLimit(
  bucket: string,
  request: NextRequest,
  options: RateLimitOptions,
): Promise<{ allowed: boolean; subject: string }> {
  const subject = clientIp(request)
  if (!isSupabaseAdminConfigured()) return { allowed: true, subject }
  try {
    const { data, error } = await getSupabaseAdminClient().rpc("consume_rate_limit", {
      p_bucket: bucket,
      p_subject: subject,
      p_limit: options.limit,
      p_window_seconds: options.windowSeconds,
    })
    if (error) return { allowed: true, subject }
    return { allowed: data !== false, subject }
  } catch {
    return { allowed: true, subject }
  }
}
