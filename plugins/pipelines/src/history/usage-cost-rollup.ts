import type { RunCost } from '../contracts/pipelines-exports-v1'
import { sha256Hex } from '../store/pipelines-db'

const SECRET_NAME = String.raw`(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)`

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{16,}\b/g,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g,
  /(:\/\/)(?:[^\s/@:]*:[^\s/@]+|[^\s/@:]{8,})(?=@)/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b(Authorization\\?["']?\s*[:=]\s*\\?["']?(?:[A-Za-z]+\s+)?)(?:[^\s'"\\]|\\(?!["'])){4,}/gi,
  new RegExp(
    String.raw`(${SECRET_NAME}["']?\s*[:=]\s*)(?:"(?:[^"\\\n]|\\.){4,}"|'(?:[^'\\\n]|\\.){4,}')`,
    'gi'
  ),
  new RegExp(
    String.raw`(${SECRET_NAME}\\?["']?\s*[:=]\s*\\?["']?)(?:[^\s'",;\\]|\\(?!["'])){4,}`,
    'gi'
  )
]

export type UsageSample = {
  session_id: string
  captured_at: number
  micros: string | null
  currency: string | null
  quality: RunCost['quality']
}

/** One agent session's part in one stage of a run. */
export type StageSessionUse = {
  runId: string
  stageId: string
  sessionId: string
  startedMs: number
}

/** What one sample added to its session's cost; `added` is null when the amount is unknown. */
export type StageSessionCost = Omit<StageSessionUse, 'startedMs'> & {
  added: bigint | null
  currency: string | null
  quality: RunCost['quality']
}

/** The host names a session in usage samples by this digest, not by the id it was launched with. */
export function usageSessionKeys(sessionId: string, projectKeys: readonly string[]): string[] {
  return [
    sessionId,
    ...projectKeys.map((projectKey) => sha256Hex(JSON.stringify([projectKey, sessionId])))
  ]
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
 * Splits each session's running total into what every sample added, and gives that to the stage the
 * session was working on. Samples come in time order. A total below the last one means the agent restarted its count.
 */
export function attributeSessionCosts(
  samples: readonly UsageSample[],
  usesByKey: ReadonlyMap<string, readonly StageSessionUse[]>
): StageSessionCost[] {
  const totals = new Map<string, bigint>()
  return samples.flatMap((sample) => {
    const uses = usesByKey.get(sample.session_id) ?? []
    const use = uses.findLast((item) => item.startedMs <= sample.captured_at) ?? uses[0]
    if (!use) {
      return []
    }
    let added: bigint | null = null
    if (sample.micros !== null && sample.currency !== null && sample.quality !== 'unavailable') {
      const key = `${sample.session_id}\0${sample.currency}`
      const total = BigInt(sample.micros)
      const before = totals.get(key) ?? 0n
      added = total >= before ? total - before : total
      totals.set(key, total)
    }
    const { runId, stageId, sessionId } = use
    const { currency, quality } = sample
    return [{ runId, stageId, sessionId, added, currency, quality }]
  })
}

/** Totals the costs of the given sessions; one without a known cost makes the total partial. */
export function rollupUsageCosts(
  costs: readonly StageSessionCost[],
  uses: readonly StageSessionUse[]
): RunCost {
  const known = costs.filter((cost) => cost.added !== null)
  const currency = known[0]?.currency ?? null
  if (currency === null) {
    return { currency: null, micros: null, quality: 'unavailable' }
  }
  const useKey = (use: Omit<StageSessionUse, 'startedMs'>) =>
    JSON.stringify([use.runId, use.stageId, use.sessionId])
  const priced = new Set(known.map(useKey))
  const oneCurrency = known.every((cost) => cost.currency === currency)
  const complete =
    oneCurrency &&
    costs.every((cost) => cost.added !== null && cost.quality !== 'partial') &&
    uses.every((use) => priced.has(useKey(use)))
  return {
    currency,
    micros: oneCurrency
      ? known.reduce((sum, cost) => sum + (cost.added ?? 0n), 0n).toString()
      : null,
    quality: !complete
      ? 'partial'
      : known.some((cost) => cost.quality === 'estimated')
        ? 'estimated'
        : 'reported'
  }
}
