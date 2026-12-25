import type { CaseFacts } from '../dataset/evaluation-case'
import { median, totalCost, type CostTotal } from '../overview/run-overview'
import type { Spend, Tokens } from './review-plan'
import type { Finding } from './review-report'

type Severity = Finding['severity']
export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const satisfies Severity[]

/** What a finding turned out to be. Two findings with one target are the same objection. */
export type Judged = {
  verdict: 'defect' | 'false-alarm' | 'unresolved'
  target: string
  severity: Severity
}
export type ScoredCase = {
  taskId: string
  label: CaseFacts['label']
  taskClass?: CaseFacts['taskClass']
  risk?: CaseFacts['risk']
  /** Confirmed defects, also those that a ruling added. */
  defects: { id: string; severity: Severity; known: boolean }[]
}
export type ScoredReview = {
  taskId: string
  armId: string
  repeat: number
  outcome: 'completed' | 'incomplete' | 'not-run'
  reason: string | null
  /** Whether a reviewer was started, and so may have cost something. */
  ran: boolean
  findings: Judged[]
  durationMs: number | null
  spend: Spend
  tokens: Tokens
}

/** `of` is the denominator. With none there is no share, which isn't the same as zero. */
export type Share = { count: number; of: number }
export type SpendTotal = Pick<CostTotal, 'totals' | 'quality'>
export type ArmMetrics = {
  planned: number
  completed: number
  notRun: number
  incomplete: { reason: string; count: number }[]
  /** Defects caught in completed reviews. */
  recall: Share
  /** The same, with every incomplete review counted as a miss. */
  recallWithIncomplete: Share
  /** Confirmed defects among the settled objections. */
  precision: Share
  /** Completed reviews of clean controls that raised a false alarm. */
  cleanFalsePositives: Share
  /** Completed reviews of clean controls that wait for a ruling. */
  cleanUndecided: number
  falseAlarms: number
  unresolved: number
  duplicates: number
  newDefects: number
  recallBySeverity: { severity: Severity; recall: Share }[]
  severityAgreed: Share
  time: { medianMs: number | null; minMs: number | null; maxMs: number | null; totalMs: number }
  spend: SpendTotal
  /** Null with one repeat, because then nothing was repeated. */
  recallByRepeat: { lowest: Share; highest: Share } | null
  /** Defects caught in some completed repeats and missed in others. */
  unsteadyDefects: Share | null
}

type Cases = ReadonlyMap<string, ScoredCase>
export const share = (items: readonly boolean[]): Share => ({
  count: items.filter(Boolean).length,
  of: items.length
})
export const targets = (review: ScoredReview, verdict: Judged['verdict']) =>
  new Set(review.findings.filter((item) => item.verdict === verdict).map(({ target }) => target))
const confirmedIn = (cases: Cases, { taskId }: ScoredReview) => cases.get(taskId)?.defects ?? []
/** A control with a confirmed defect was never clean. */
export const isClean = (cases: Cases, review: ScoredReview) =>
  cases.get(review.taskId)?.label === 'clean-control' && confirmedIn(cases, review).length === 0

export function catches(cases: Cases, review: ScoredReview, severity?: Severity): boolean[] {
  const caught = targets(review, 'defect')
  return confirmedIn(cases, review)
    .filter((defect) => severity === undefined || defect.severity === severity)
    .map(({ id }) => review.outcome === 'completed' && caught.has(id))
}

export function totalSpend(reviews: readonly Pick<ScoredReview, 'ran' | 'spend'>[]): SpendTotal {
  const { totals, quality } = totalCost(
    reviews
      .filter(({ ran }) => ran)
      .map(({ spend }) => ({
        currency: spend?.currency ?? null,
        micros: spend?.micros ?? null,
        quality: spend ? (spend.quality ?? 'reported') : 'unavailable'
      }))
  )
  return { totals, quality }
}

function repeatSpread(cases: Cases, completed: readonly ScoredReview[]) {
  const repeats = [...new Set(completed.map(({ repeat }) => repeat))]
  if (repeats.length < 2) {
    return { recallByRepeat: null, unsteadyDefects: null }
  }
  const shares = repeats
    .map((repeat) =>
      share(
        completed
          .filter((review) => review.repeat === repeat)
          .flatMap((review) => catches(cases, review))
      )
    )
    .filter(({ of }) => of > 0)
    // Repeats finish in a random order, so equal shares need an order of their own.
    .sort((a, b) => a.count / a.of - b.count / b.of || a.of - b.of)
  const [lowest, highest] = [shares[0], shares.at(-1)]
  const repeated = [...cases.values()].flatMap(({ taskId, defects }) => {
    const seen = completed.filter((review) => review.taskId === taskId)
    return seen.length < 2
      ? []
      : defects.map(({ id }) => {
          const hits = seen.filter((review) => targets(review, 'defect').has(id)).length
          return hits > 0 && hits < seen.length
        })
  })
  return {
    recallByRepeat: lowest && highest ? { lowest, highest } : null,
    unsteadyDefects: share(repeated)
  }
}

/** Pure, so the same reviews always score the same. */
export function scoreArm(
  caseList: readonly ScoredCase[],
  reviews: readonly ScoredReview[]
): ArmMetrics {
  const cases: Cases = new Map(caseList.map((item) => [item.taskId, item]))
  const completed = reviews.filter(({ outcome }) => outcome === 'completed')
  const incomplete = reviews.filter(({ outcome }) => outcome === 'incomplete')
  const reasons = [...new Set(incomplete.map(({ reason }) => reason ?? 'unknown'))].sort()
  const clean = completed.filter((review) => isClean(cases, review))
  const alarmed = clean.map((review) => targets(review, 'false-alarm').size > 0)
  const undecided = clean.filter(
    (review) => targets(review, 'false-alarm').size === 0 && targets(review, 'unresolved').size > 0
  )
  const count = (verdict: Judged['verdict']) =>
    completed.reduce((sum, review) => sum + targets(review, verdict).size, 0)
  const [caught, falseAlarms, unresolved] = [
    count('defect'),
    count('false-alarm'),
    count('unresolved')
  ]
  const times = completed
    .flatMap(({ durationMs }) => durationMs ?? [])
    .sort((left, right) => left - right)
  const agreed = completed.flatMap((review) =>
    confirmedIn(cases, review).flatMap(({ id, severity, known }) => {
      const found = review.findings.find((item) => item.verdict === 'defect' && item.target === id)
      return known && found ? [found.severity === severity] : []
    })
  )
  return {
    planned: reviews.length,
    completed: completed.length,
    notRun: reviews.length - completed.length - incomplete.length,
    incomplete: reasons.map((reason) => ({
      reason,
      count: incomplete.filter((review) => (review.reason ?? 'unknown') === reason).length
    })),
    recall: share(completed.flatMap((review) => catches(cases, review))),
    recallWithIncomplete: share(
      [...completed, ...incomplete].flatMap((review) => catches(cases, review))
    ),
    precision: { count: caught, of: caught + falseAlarms },
    cleanFalsePositives: {
      count: alarmed.filter(Boolean).length,
      of: clean.length - undecided.length
    },
    cleanUndecided: undecided.length,
    falseAlarms,
    unresolved,
    duplicates: completed.reduce(
      (sum, { findings }) =>
        sum + findings.length - new Set(findings.map(({ target }) => target)).size,
      0
    ),
    newDefects: completed.reduce(
      (sum, review) =>
        sum +
        confirmedIn(cases, review).filter(
          ({ id, known }) => !known && targets(review, 'defect').has(id)
        ).length,
      0
    ),
    recallBySeverity: SEVERITIES.map((severity) => ({
      severity,
      recall: share(completed.flatMap((review) => catches(cases, review, severity)))
    })).filter(({ recall }) => recall.of > 0),
    severityAgreed: share(agreed),
    time: {
      medianMs: median(times),
      minMs: times[0] ?? null,
      maxMs: times.at(-1) ?? null,
      totalMs: reviews.reduce((sum, { durationMs }) => sum + (durationMs ?? 0), 0)
    },
    spend: totalSpend(reviews),
    ...repeatSpread(cases, completed)
  }
}

export type Combination = {
  baseId: string
  addedId: string
  /** Rounds that both reviewers completed, out of those planned. */
  pairs: Share
  /** Defects that the added reviewer caught at least once and the base never did. */
  uniqueDefects: number
  /** The same, counted once for every round. */
  addedCatches: number
  sharedCatches: number
  /** False alarms that the base didn't raise in the same round. */
  addedFalseAlarms: number
  /** Of every review it ran, because an incomplete one costs too. */
  addedTimeMs: number
  addedSpend: SpendTotal
}

/** What a second reviewer adds to a first one, with the same objection counted once. */
export function combineArms(
  baseId: string,
  addedId: string,
  reviews: readonly ScoredReview[]
): Combination {
  const of = (armId: string) => reviews.filter((review) => review.armId === armId)
  const rounds = of(baseId).map((base) => ({
    base,
    added: of(addedId).find(
      ({ taskId, repeat }) => taskId === base.taskId && repeat === base.repeat
    )
  }))
  const pairs = rounds.flatMap(({ base, added }) =>
    added && base.outcome === 'completed' && added.outcome === 'completed' ? [{ base, added }] : []
  )
  const caughtBy = (side: 'base' | 'added') =>
    new Set(
      pairs.flatMap((pair) =>
        [...targets(pair[side], 'defect')].map((id) => `${pair[side].taskId}/${id}`)
      )
    )
  const [baseEver, addedEver] = [caughtBy('base'), caughtBy('added')]
  const only = (verdict: Judged['verdict']) =>
    pairs.reduce((sum, { base, added }) => {
      const known = targets(base, verdict)
      return sum + [...targets(added, verdict)].filter((target) => !known.has(target)).length
    }, 0)
  const addedCatches = only('defect')
  return {
    baseId,
    addedId,
    pairs: { count: pairs.length, of: rounds.length },
    uniqueDefects: [...addedEver].filter((id) => !baseEver.has(id)).length,
    addedCatches,
    sharedCatches:
      pairs.reduce((sum, { added }) => sum + targets(added, 'defect').size, 0) - addedCatches,
    addedFalseAlarms: only('false-alarm'),
    addedTimeMs: of(addedId).reduce((sum, { durationMs }) => sum + (durationMs ?? 0), 0),
    addedSpend: totalSpend(of(addedId))
  }
}
