import type { RunCost } from '../contracts/pipelines-exports-v1'

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b((?:password|passwd|secret|token|api_?key)\s*[:=]\s*)[^\s'",;]{4,}/gi
]

export type UsageRow = {
  sample_id: string
  session_id: string
  run_id: string | null
  stage_id: string | null
  revision: number
  captured_at: number
  micros: string | null
  currency: string | null
  quality: RunCost['quality']
}

/** Strips credentials and bounds diagnostic text before saving or returning it (#1017). */
export function redactDiagnostic(input: string, maxChars = 1000): string {
  let text = input
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (match, prefix?: string) =>
      typeof prefix === 'string' && prefix.length > 0 && match.startsWith(prefix)
        ? `${prefix}[REDACTED]`
        : '[REDACTED]'
    )
  }
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text
}

/**
 * Computes incremental cost without double-counting resumed/cumulative sessions (#1017).
 * Uses high-water marks per (sessionId, currency) in BigInt micros and distinguishes
 * unavailable/partial data from zero.
 */
export function rollupUsageCosts(samples: readonly UsageRow[]): RunCost {
  if (samples.length === 0) {
    return { currency: null, micros: null, quality: 'unavailable' }
  }
  const ordered = [...samples].sort(
    (a, b) => a.captured_at - b.captured_at || a.sample_id.localeCompare(b.sample_id)
  )
  const highWater = new Map<string, bigint>()
  let total = 0n
  let currency: string | null = null
  let sawReported = false
  let sawEstimated = false
  let sawUnavailableOrPartial = false
  let currencyConflict = false

  for (const sample of ordered) {
    if (sample.micros === null || sample.currency === null || sample.quality === 'unavailable') {
      sawUnavailableOrPartial = true
      continue
    }
    if (sample.quality === 'partial') {
      sawUnavailableOrPartial = true
    } else if (sample.quality === 'estimated') {
      sawEstimated = true
    } else {
      sawReported = true
    }
    if (currency === null) {
      currency = sample.currency
    } else if (currency !== sample.currency) {
      currencyConflict = true
      continue
    }
    const key = `${sample.session_id}\0${sample.currency}`
    const value = BigInt(sample.micros)
    const prev = highWater.get(key) ?? 0n
    if (value > prev) {
      total += value - prev
      highWater.set(key, value)
    }
  }

  if (currencyConflict || (sawUnavailableOrPartial && (sawReported || sawEstimated))) {
    return {
      currency,
      micros: currency && !currencyConflict ? total.toString() : null,
      quality: 'partial'
    }
  }
  if (!sawReported && !sawEstimated) {
    return { currency: null, micros: null, quality: 'unavailable' }
  }
  return {
    currency,
    micros: total.toString(),
    quality: sawEstimated ? 'estimated' : 'reported'
  }
}
