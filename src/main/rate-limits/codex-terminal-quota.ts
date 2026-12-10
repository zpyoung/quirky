import { z } from 'zod'
import { getMainHttpClient } from '../network/http-client'
import { requestCodexBackendUsagePayload } from './codex-backend-usage-client'

// The backend's reachability flags are authoritative; window percentages are not.
const windowSchema = z.object({ reset_at: z.number().int().positive() })
const usageSchema = z.object({
  plan_type: z.string().min(1),
  rate_limit: z.object({
    allowed: z.boolean(),
    limit_reached: z.boolean(),
    primary_window: windowSchema.nullish(),
    secondary_window: windowSchema.nullish()
  }),
  rate_limit_reached_type: z.object({ type: z.string() }).nullish(),
  credits: z.object({ has_credits: z.boolean(), unlimited: z.boolean() }).nullish(),
  spend_control: z.object({ reached: z.boolean() }).nullish(),
  additional_rate_limits: z.array(z.unknown()).nullish()
})

export async function readCodexTerminalQuota(
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<{ state: 'exhausted' | 'available'; validUntil: number } | null> {
  try {
    const payload = await requestCodexBackendUsagePayload(
      (url, init) =>
        getMainHttpClient().fetch(url, { ...init, credentials: 'omit', redirect: 'error' }),
      headers,
      signal
    )
    const result = usageSchema.safeParse(payload)
    if (signal.aborted || !result.success) {
      return null
    }
    const usage = result.data
    const { rate_limit: limit, rate_limit_reached_type: reached } = usage
    if (usage.spend_control?.reached || usage.additional_rate_limits?.length) {
      return null
    }
    const now = Date.now()
    const resets = [limit.primary_window, limit.secondary_window].flatMap((window) =>
      window ? [window.reset_at * 1000] : []
    )
    if (!resets.length || resets.some((reset) => reset <= now)) {
      return null
    }
    const validUntil = Math.min(now + 5_000, ...resets)
    if (limit.allowed && !limit.limit_reached && !reached) {
      return { state: 'available', validUntil }
    }
    if (
      !limit.allowed &&
      limit.limit_reached &&
      reached?.type === 'rate_limit_reached' &&
      !usage.credits?.has_credits &&
      !usage.credits?.unlimited
    ) {
      return { state: 'exhausted', validUntil }
    }
    return null
  } catch {
    return null
  }
}
