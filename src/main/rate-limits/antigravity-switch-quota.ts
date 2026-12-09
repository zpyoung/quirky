import { z } from 'zod'
import type { ProviderRateLimits } from '../../shared/rate-limit-types'

const poolForBucket = {
  'gemini-weekly': 'gemini',
  'gemini-5h': 'gemini',
  '3p-weekly': 'third-party',
  '3p-5h': 'third-party'
} as const
const groupsSchema = z.array(
  z.object({
    name: z.string().min(1),
    buckets: z
      .array(
        z.object({
          id: z.string(),
          window: z.string(),
          remaining_fraction: z.unknown(),
          reset_time: z.unknown(),
          disabled: z.boolean().optional()
        })
      )
      .min(1)
  })
)

type Pool = (typeof poolForBucket)[keyof typeof poolForBucket]
export type AntigravitySwitchQuota = ReadonlyArray<{
  pool: Pool
  remaining: number
  resetsAt: number
}>

// Transported only alongside the original, successful host CLI result; never a wire or vault field.
const observed = new WeakMap<ProviderRateLimits, AntigravitySwitchQuota>()

export function recordAntigravitySwitchQuota(
  limits: ProviderRateLimits,
  quota: AntigravitySwitchQuota
): void {
  observed.set(limits, quota)
}

export function readAntigravitySwitchQuota(
  limits: ProviderRateLimits
): AntigravitySwitchQuota | undefined {
  return observed.get(limits)
}

function isKnownBucket(id: string): id is keyof typeof poolForBucket {
  return Object.hasOwn(poolForBucket, id)
}

export function parseAntigravitySwitchQuota(groups: unknown[]): AntigravitySwitchQuota | undefined {
  const parsed = groupsSchema.safeParse(groups)
  if (!parsed.success) {
    return undefined
  }
  const seen = new Set<string>()
  const windows: AntigravitySwitchQuota[number][] = []
  for (const group of parsed.data) {
    for (const {
      id,
      window,
      remaining_fraction: remaining,
      reset_time,
      disabled
    } of group.buckets) {
      if (!isKnownBucket(id) || seen.has(id) || window !== id.slice(id.indexOf('-') + 1)) {
        return undefined
      }
      seen.add(id)
      if (disabled === true) {
        continue
      }
      if (
        typeof remaining !== 'number' ||
        !Number.isFinite(remaining) ||
        remaining < 0 ||
        remaining > 1 ||
        typeof reset_time !== 'string'
      ) {
        return undefined
      }
      const resetsAt = Date.parse(reset_time)
      if (!Number.isFinite(resetsAt) || resetsAt <= 0) {
        return undefined
      }
      windows.push({ pool: poolForBucket[id], remaining, resetsAt })
    }
  }
  return windows.some(({ pool }) => pool === 'gemini') &&
    windows.some(({ pool }) => pool === 'third-party')
    ? windows
    : undefined
}
