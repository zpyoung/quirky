/**
 * Bounded parsing for the trajectory inspector (FAB-69/71/74): shared primitives, the host
 * summary bounds and the user-requested comparison projection. Oversized or malformed
 * stored payloads are rejected by construction; the view only renders these shapes.
 */

export type LiveSpendGroup = { currency: string; micros: string; requests: number }

export type LiveHandle = { run: string; attempt: string }

export type LiveComparison =
  | {
      kind: 'compare'
      generation: string | null
      objective: number | null
      left: LiveHandle
      right: LiveHandle
      commonSteps: number
      firstDivergence: {
        leftIndex: number | null
        rightIndex: number | null
        leftKey: string | null
        rightKey: string | null
      }
      leftOnly: { keys: string[]; total: number }
      rightOnly: { keys: string[]; total: number }
      spend: {
        sharedPrefixSteps: number
        combined: LiveSpendGroup[]
        left: LiveSpendGroup[]
        right: LiveSpendGroup[]
      }
      coverage: { gaps: string[]; leftGaps: string[]; rightGaps: string[] }
    }
  | {
      kind: 'similar'
      mode: 'similar' | 'recoveries'
      generation: string | null
      objective: number | null
      searchedAttempts: number
      eligibleAttempts: number
      dedupedAttempts: number
      insufficientEvidence: boolean
      matches: {
        handle: LiveHandle
        score: number
        recovery: string | null
        explanations: string[]
        mismatches: string[]
        spend: LiveSpendGroup[]
      }[]
    }

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

export const countOf = (value: unknown): number => {
  const parsed = numberOrNull(value)
  return parsed === null ? 0 : Math.max(0, Math.trunc(parsed))
}

// Mirrors the host summary bounds, so a stale or oversized payload renders bounded too.
export const MAX_ATTEMPTS = 16
export const MAX_FINDINGS = 16
export const MAX_EVIDENCE = 8
export const MAX_EVIDENCE_EVENTS = 6
export const MAX_COVERAGE_GAPS = 16
export const MAX_TEXT = 512
export const MAX_PAGES = 8
export const MAX_PAGE_EVENTS = 48
export const PAGE_SIZE = 6
export const MAX_COMPARE_KEYS = 8
export const MAX_HISTORY_MATCHES = 8
export const MAX_HISTORY_TEXTS = 8
export const MAX_SPEND_GROUPS = 8
export const MAX_HISTORY_GAPS = 16
export const MAX_HANDLE = 128
export const MAX_STEP_KEY = 128

/** Deduped strings from the first `max` entries only: the rest of an oversized payload is never walked. */
export function boundedStrings(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value.slice(0, max)) {
    if (typeof item !== 'string' || item.length > MAX_TEXT || seen.has(item)) {
      continue
    }
    seen.add(item)
    out.push(item)
  }
  return out
}

/** One bounded opaque token, or null: oversized or malformed stored text never reaches the view. */
function tokenOf(value: unknown, max: number): string | null {
  if (typeof value !== 'string' || value === '' || value.length > max) {
    return null
  }
  return value
}

export function indexOf(value: unknown): number | null {
  const parsed = numberOrNull(value)
  return parsed !== null && parsed >= 0 ? Math.trunc(parsed) : null
}

function handleOf(value: unknown): LiveHandle | null {
  if (!isRecord(value)) {
    return null
  }
  const run = tokenOf(value.run, MAX_HANDLE)
  const attempt = tokenOf(value.attempt, MAX_HANDLE)
  return run === null || attempt === null ? null : { run, attempt }
}

function spendGroupsOf(value: unknown): LiveSpendGroup[] {
  if (!Array.isArray(value)) {
    return []
  }
  return value.slice(0, MAX_SPEND_GROUPS).flatMap((item) => {
    if (!isRecord(item)) {
      return []
    }
    const currency = tokenOf(item.currency, 32)
    const micros = item.micros
    if (currency === null || typeof micros !== 'string' || !/^\d{1,32}$/.test(micros)) {
      return []
    }
    return [{ currency, micros, requests: countOf(item.requests) }]
  })
}

export function spendTextOf(groups: LiveSpendGroup[]): string {
  return groups.length > 0
    ? groups.map((group) => `${group.micros} ${group.currency} micros`).join(', ')
    : 'unknown'
}

export function readComparison(value: unknown): LiveComparison | null {
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!isRecord(parsed) || parsed.version !== 1) {
    return null
  }
  const generation =
    typeof parsed.generation === 'string' &&
    parsed.generation !== '' &&
    parsed.generation.length > 128
      ? null
      : typeof parsed.generation === 'string' && parsed.generation !== ''
        ? parsed.generation
        : null
  if (parsed.kind === 'compare') {
    const left = handleOf(parsed.left)
    const right = handleOf(parsed.right)
    if (left === null || right === null || !isRecord(parsed.firstDivergence)) {
      return null
    }
    const divergence = parsed.firstDivergence
    const leftOnly = isRecord(parsed.leftOnly) ? parsed.leftOnly : {}
    const rightOnly = isRecord(parsed.rightOnly) ? parsed.rightOnly : {}
    const spend = isRecord(parsed.spend) ? parsed.spend : {}
    const coverage = isRecord(parsed.coverage) ? parsed.coverage : {}
    return {
      kind: 'compare',
      generation,
      objective: indexOf(parsed.objective),
      left,
      right,
      commonSteps: countOf(parsed.commonSteps),
      firstDivergence: {
        leftIndex: indexOf(divergence.leftIndex),
        rightIndex: indexOf(divergence.rightIndex),
        leftKey: tokenOf(divergence.leftKey, MAX_STEP_KEY),
        rightKey: tokenOf(divergence.rightKey, MAX_STEP_KEY)
      },
      leftOnly: {
        keys: boundedStrings(leftOnly.keys, MAX_COMPARE_KEYS),
        total: countOf(leftOnly.total)
      },
      rightOnly: {
        keys: boundedStrings(rightOnly.keys, MAX_COMPARE_KEYS),
        total: countOf(rightOnly.total)
      },
      spend: {
        sharedPrefixSteps: countOf(spend.sharedPrefixSteps),
        combined: spendGroupsOf(spend.combined),
        left: spendGroupsOf(spend.left),
        right: spendGroupsOf(spend.right)
      },
      coverage: {
        gaps: boundedStrings(coverage.gaps, MAX_HISTORY_GAPS),
        leftGaps: boundedStrings(coverage.leftGaps, MAX_HISTORY_GAPS),
        rightGaps: boundedStrings(coverage.rightGaps, MAX_HISTORY_GAPS)
      }
    }
  }
  if (parsed.kind === 'similar') {
    const matches = Array.isArray(parsed.matches)
      ? parsed.matches.slice(0, MAX_HISTORY_MATCHES).flatMap((item) => {
          if (!isRecord(item)) {
            return []
          }
          const handle = handleOf(item.handle)
          if (handle === null) {
            return []
          }
          const scored = numberOrNull(item.score)
          return [
            {
              handle,
              score: scored === null ? 0 : Math.trunc(scored),
              recovery: tokenOf(item.recovery, 64),
              explanations: boundedStrings(item.explanations, MAX_HISTORY_TEXTS),
              mismatches: boundedStrings(item.mismatches, MAX_HISTORY_TEXTS),
              spend: spendGroupsOf(item.spend)
            }
          ]
        })
      : []
    return {
      kind: 'similar',
      mode: parsed.mode === 'recoveries' ? 'recoveries' : 'similar',
      generation,
      objective: indexOf(parsed.objective),
      searchedAttempts: countOf(parsed.searchedAttempts),
      eligibleAttempts: countOf(parsed.eligibleAttempts),
      dedupedAttempts: countOf(parsed.dedupedAttempts),
      insufficientEvidence: parsed.insufficientEvidence === true,
      matches
    }
  }
  return null
}
