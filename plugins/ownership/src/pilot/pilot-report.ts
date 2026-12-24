import type { Context } from '@quirky/plugin-sdk'
import type { Change, Consultation, Verdict } from '../store/ownership-records'

/** Changes a person has judged before anything may be turned on. */
export const REVIEWS_REQUIRED = 5
const COST_SESSION_LIMIT = 50

type Cost = {
  totals: { currency: string; micros: string }[]
  /** `partial` when some sessions have no usage, `unavailable` when none do. Never zero for unknown. */
  quality: 'reported' | 'estimated' | 'partial' | 'unavailable' | 'none'
}
type Arm = {
  changes: number
  held: number
  verdicts: Record<Verdict, number>
  unreviewed: number
  /** Null until every reviewed change has a time. */
  reviewMinutes: number | null
}

export function reviewedChanges(changes: readonly Change[], domain?: string): number {
  return changes.filter(
    ({ assessment, requirements, held }) =>
      assessment !== null &&
      (domain === undefined ||
        requirements.some((entry) => entry.domain === domain) ||
        held.some((entry) => entry.domain === domain))
  ).length
}

function median(values: readonly number[]): number | null {
  const sorted = values.toSorted((a, b) => a - b)
  const middle = sorted.length >> 1
  const upper = sorted[middle]
  if (upper === undefined) {
    return null
  }
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? upper) + upper) / 2
}

function arm(changes: readonly Change[]): Arm {
  const verdicts: Arm['verdicts'] = { useful: 0, 'false-objection': 0, missed: 0, clean: 0 }
  const reviewed = changes.flatMap(({ assessment }) => assessment ?? [])
  for (const { verdict } of reviewed) {
    verdicts[verdict] += 1
  }
  return {
    changes: changes.length,
    held: changes.filter(({ held }) => held.length > 0).length,
    verdicts,
    unreviewed: changes.length - reviewed.length,
    reviewMinutes:
      reviewed.length > 0 && reviewed.every(({ minutes }) => minutes !== null)
        ? reviewed.reduce((total, { minutes }) => total + (minutes ?? 0), 0)
        : null
  }
}

/** Agents-on and agents-off changes are counted apart, so one can be compared with the other. */
export function pilotReport(
  changes: readonly Change[],
  consultations: readonly Consultation[],
  cost: Cost
) {
  const checked = changes.filter(({ checks }) => checks.count > 0)
  const woken = consultations.filter(({ ownerSessionId }) => ownerSessionId !== null)
  const withAgents = new Set(woken.map(({ changeId }) => changeId))
  const reasons = new Map<string, number>()
  for (const { held } of checked) {
    for (const reason of new Set(held.flatMap((entry) => entry.reasons))) {
      const kind = reason.split(':')[0] ?? reason
      reasons.set(kind, (reasons.get(kind) ?? 0) + 1)
    }
  }
  const latency = (personal: boolean) =>
    median(
      consultations.flatMap(({ state, answeredBy, filedAt, settledAt }) =>
        state === 'settled' &&
        settledAt !== null &&
        (answeredBy?.startsWith('person:') ?? false) === personal
          ? [settledAt - filedAt]
          : []
      )
    )
  const checks = checked.reduce((total, change) => total + change.checks.count, 0)
  return {
    required: REVIEWS_REQUIRED,
    reviewed: reviewedChanges(changes),
    withoutAgents: arm(checked.filter(({ id }) => !withAgents.has(id))),
    withAgents: arm(checked.filter(({ id }) => withAgents.has(id))),
    heldFor: [...reasons]
      .map(([reason, count]) => ({ reason, count }))
      .toSorted((a, b) => b.count - a.count || a.reason.localeCompare(b.reason)),
    consultations: {
      asked: consultations.length,
      woken: woken.length,
      toPerson: consultations.filter(({ answerBy }) => answerBy === 'owner').length,
      overdue: consultations.filter(({ overdue }) => overdue).length,
      ownerMs: latency(false),
      personMs: latency(true)
    },
    checks: {
      count: checks,
      averageMs:
        checks > 0
          ? Math.round(
              checked.reduce((total, change) => total + change.checks.milliseconds, 0) / checks
            )
          : null
    },
    cost
  }
}

/** What waking owners cost. A session with no usage makes the total partial. */
export async function consultationCost(
  agentUsage: Pick<Context['agentUsage'], 'session'>,
  projectKey: string,
  consultations: readonly Consultation[]
): Promise<Cost> {
  const sessions = [...new Set(consultations.flatMap(({ ownerSessionId }) => ownerSessionId ?? []))]
  if (sessions.length === 0) {
    return { totals: [], quality: 'none' }
  }
  const totals = new Map<string, bigint>()
  let known = 0
  let complete = sessions.length <= COST_SESSION_LIMIT
  let estimated = false
  const usages = await Promise.all(
    sessions
      .slice(-COST_SESSION_LIMIT)
      .map((sessionId) => agentUsage.session({ projectKey, sessionId }).catch(() => null))
  )
  for (const usage of usages) {
    const priced = usage?.samples.filter(
      ({ micros, currency }) => micros !== null && currency !== null
    )
    if (!usage || !priced || priced.length === 0) {
      complete = false
      continue
    }
    known += 1
    complete &&= usage.coverage === 'complete' && priced.length === usage.samples.length
    // Samples are running totals, so the highest one per currency is what the session cost.
    const highest = new Map<string, bigint>()
    for (const { micros, currency, quality } of priced) {
      estimated ||= quality === 'estimated'
      complete &&= quality !== 'partial' && quality !== 'unavailable'
      if (micros !== null && currency !== null) {
        const value = BigInt(micros)
        highest.set(
          currency,
          value > (highest.get(currency) ?? 0n) ? value : (highest.get(currency) ?? 0n)
        )
      }
    }
    for (const [currency, value] of highest) {
      totals.set(currency, (totals.get(currency) ?? 0n) + value)
    }
  }
  return {
    totals: [...totals].map(([currency, micros]) => ({ currency, micros: micros.toString() })),
    quality:
      known === 0 ? 'unavailable' : !complete ? 'partial' : estimated ? 'estimated' : 'reported'
  }
}
