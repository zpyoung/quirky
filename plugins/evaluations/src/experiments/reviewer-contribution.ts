import { toMeasuredEffect, type MeasuredEffect } from '../evidence/evaluation-verdict'
import {
  COST_UNIT,
  decisionReason,
  type DecisionReason,
  type EvaluationMetric
} from '../evidence/evidence-records'
import type { ValueBounds } from '../evidence/mean-interval'
import { exactRange, subtractRanges, UNKNOWN_RANGE, type UnitRange } from '../evidence/unit-range'
import { pairedMetricInterval } from '../evidence/metric-interval'
import {
  comparisonTail,
  trialBounds,
  type ExperimentArm,
  type FrozenPlan,
  type PlannedCase
} from './experiment-plan'
import { caseStrata, familyUnits, heldBounds } from './paired-effects'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

export type ReviewerRun = {
  operationId: string
  reviewerId: string
  /** `incomplete` is neither a miss nor a clean pass. */
  status: 'completed' | 'incomplete'
  findings: {
    findingId: string
    defectId: string | null
    resolution: 'confirmed' | 'false-alarm' | 'disputed'
  }[]
  /** Null when unmeasured, never zero. */
  costMicros: number | null
  elapsedMs: number | null
}

/** Known independently of every reviewer in the experiment. */
export type ConfirmedDefect = { caseId: string; defectId: string }

type PerArm<Value> = { baseline: Value; candidate: Value }

export type ReviewerStratum = {
  taskClass: string | null
  risk: string | null
  /** Defects found by one reviewer of the larger set, and by several. A repeat adds nothing. */
  exclusive: (ConfirmedDefect & { reviewerId: string })[]
  shared: (ConfirmedDefect & { reviewerIds: string[] })[]
  /** Found only by the larger set. Without an extra reviewer behind it, it is run-to-run luck. */
  added: (ConfirmedDefect & { byExtraReviewer: boolean })[]
  missed: PerArm<ConfirmedDefect[]>
  falseAlarms: PerArm<number>
  unresolved: PerArm<number>
  plannedPairs: number
  incompletePairs: { blockId: string; caseId: string; repeat: number }[]
  /** The larger set minus the smaller one, per case. */
  detection: MeasuredEffect
  cost: MeasuredEffect
  time: MeasuredEffect
}

export type ReviewerContribution =
  | { ok: true; armId: string; strata: ReviewerStratum[] }
  | { ok: false; reasons: DecisionReason[] }

type Block = {
  blockId: string
  repeat: number
  planned: PlannedCase
  runs: PerArm<ReviewerRun[]>
  isComplete: boolean
}

const DETECTION: EvaluationMetric = {
  id: 'confirmed-defects-found',
  unit: 'share',
  direction: 'maximize',
  tolerance: 0,
  limit: null,
  category: 'quality',
  range: { min: 0, max: 1 }
}
const COST: EvaluationMetric = {
  id: 'review-cost',
  unit: COST_UNIT,
  direction: 'minimize',
  tolerance: 0,
  limit: null,
  category: 'cost',
  range: null
}
const TIME: EvaluationMetric = { ...COST, id: 'review-time', unit: 'ms', category: 'latency' }

function setProblems({ baseline, candidates }: FrozenPlan['plan'], arm: ExperimentArm | undefined) {
  if (!arm) {
    return [decisionReason('arm_unknown', candidates.map(({ armId }) => armId).join(','))]
  }
  const isNested =
    baseline.reviewerIds.length > 0 &&
    baseline.reviewerIds.every((id) => arm.reviewerIds.includes(id)) &&
    new Set(arm.reviewerIds).size > new Set(baseline.reviewerIds).size
  return isNested ? [] : [decisionReason('reviewer_sets_not_nested', arm.armId)]
}

function runProblems(
  schedule: readonly PlannedTrial[],
  arms: readonly ExperimentArm[],
  reviews: readonly ReviewerRun[]
): DecisionReason[] {
  const seen = new Set<string>()
  return reviews.flatMap(({ operationId, reviewerId }) => {
    const trial = schedule.find((entry) => entry.operationId === operationId)
    const key = `${operationId}/${reviewerId}`
    const isRepeated = seen.has(key)
    seen.add(key)
    const arm = arms.find(({ armId }) => armId === trial?.armId)
    return isRepeated
      ? [decisionReason('review_repeated', key)]
      : !trial
        ? [decisionReason('trial_unknown', operationId)]
        : arm && !arm.reviewerIds.includes(reviewerId)
          ? [decisionReason('reviewer_not_planned', key)]
          : []
  })
}

function sum(values: readonly (number | null)[]): UnitRange {
  const known = values.reduce<number>((total, value) => total + (value ?? 0), 0)
  return { low: known, high: values.includes(null) ? null : known }
}

/**
 * Compares a reviewer set with the same set plus more. Only a confirmed defect ID counts as a
 * detection, once per case however many reviewers or repeats report it.
 */
export function compareReviewerSets({
  frozen,
  armId,
  reviews,
  confirmedDefects
}: {
  frozen: FrozenPlan
  armId: string
  reviews: readonly ReviewerRun[]
  confirmedDefects: readonly ConfirmedDefect[]
}): ReviewerContribution {
  const { plan } = frozen
  const { baseline } = plan
  const arm = plan.candidates.find((entry) => entry.armId === armId)
  const schedule = buildTrialSchedule(frozen)
  const reasons = [
    ...setProblems(plan, arm),
    ...runProblems(schedule, arm ? [baseline, arm] : [], reviews)
  ]
  if (!arm || reasons.length > 0) {
    return { ok: false, reasons }
  }
  const byTrial = Map.groupBy(reviews, ({ operationId }) => operationId)
  const runsOf = (trials: readonly PlannedTrial[], id: string): ReviewerRun[] =>
    trials
      .filter((trial) => trial.armId === id)
      .flatMap(({ operationId }) => byTrial.get(operationId) ?? [])
  const isFull = ({ reviewerIds }: ExperimentArm, runs: readonly ReviewerRun[]): boolean =>
    reviewerIds.every((id) =>
      runs.some(({ reviewerId, status }) => reviewerId === id && status === 'completed')
    )
  const blocks = [...Map.groupBy(schedule, ({ blockId }) => blockId)].flatMap(
    ([blockId, trials]): Block[] => {
      const { caseId, repeat } = trials[0]
      const runs = { baseline: runsOf(trials, baseline.armId), candidate: runsOf(trials, armId) }
      const isComplete = isFull(baseline, runs.baseline) && isFull(arm, runs.candidate)
      return plan.cases
        .filter((planned) => planned.caseId === caseId)
        .map((planned) => ({ blockId, repeat, planned, runs, isComplete }))
    }
  )
  const extra = arm.reviewerIds.filter((id) => !baseline.reviewerIds.includes(id))
  return {
    ok: true,
    armId,
    strata: caseStrata(frozen).map(({ taskClass, risk, caseIds }) => ({
      taskClass,
      risk,
      ...describeStratum(
        blocks.filter(({ planned }) => caseIds.has(planned.caseId)),
        confirmedDefects,
        extra,
        comparisonTail(plan),
        (metric) => trialBounds(plan, metric)
      )
    }))
  }
}

function describeStratum(
  blocks: readonly Block[],
  confirmedDefects: readonly ConfirmedDefect[],
  extra: readonly string[],
  tail: number,
  boundsOf: (metric: EvaluationMetric) => ValueBounds
): Omit<ReviewerStratum, 'taskClass' | 'risk'> {
  const complete = blocks.filter(({ isComplete }) => isComplete)
  const reviewed = new Set(complete.map(({ planned }) => planned.caseId))
  const known = new Map(
    confirmedDefects.map(({ caseId, defectId }) => [`${caseId}/${defectId}`, { caseId, defectId }])
  )
  const defects = [...known.values()].filter(({ caseId }) => reviewed.has(caseId))
  const findersOf = (
    side: keyof Block['runs'],
    { caseId, defectId }: ConfirmedDefect
  ): string[] => [
    ...new Set(
      complete
        .filter(({ planned }) => planned.caseId === caseId)
        .flatMap(({ runs }) => runs[side])
        .filter((run) => detects(run, defectId))
        .map(({ reviewerId }) => reviewerId)
    )
  ]
  const found = defects.map((defect) => ({
    defect,
    baseline: findersOf('baseline', defect),
    candidate: findersOf('candidate', defect)
  }))
  const countFindings = (side: keyof Block['runs'], wantsFalseAlarms: boolean): number =>
    new Set(
      complete.flatMap(({ planned, runs }) =>
        runs[side].flatMap(({ findings, operationId, reviewerId }) =>
          findings
            .filter(
              ({ defectId, resolution }) =>
                !(
                  resolution === 'confirmed' &&
                  defectId !== null &&
                  known.has(`${planned.caseId}/${defectId}`)
                ) && (resolution === 'false-alarm') === wantsFalseAlarms
            )
            .map(({ findingId }) => `${operationId}/${reviewerId}/${findingId}`)
        )
      )
    ).size
  const missedBy = (side: keyof Block['runs']): ConfirmedDefect[] =>
    found.filter((row) => row[side].length === 0).map(({ defect }) => defect)
  const effect = (
    metric: EvaluationMetric,
    rows: readonly Block[],
    of: (block: Block) => UnitRange,
    bounds = boundsOf(metric)
  ) =>
    toMeasuredEffect(
      metric,
      pairedMetricInterval(
        metric,
        familyUnits(rows.map((block) => ({ familyId: block.planned.familyId, range: of(block) }))),
        tail,
        bounds
      ),
      []
    )
  const amountEffect = (metric: EvaluationMetric, key: 'costMicros' | 'elapsedMs') => {
    const spent = (block: Block, side: keyof Block['runs']): UnitRange =>
      sum(block.runs[side].map((run) => run[key]))
    const bounds = boundsOf(metric)
    const isOverCap = blocks.some((block) =>
      (['baseline', 'candidate'] as const).some(
        (side) => (spent(block, side).low ?? 0) > (bounds.max ?? Infinity)
      )
    )
    return effect(
      metric,
      blocks,
      (block) =>
        block.isComplete
          ? subtractRanges(spent(block, 'candidate'), spent(block, 'baseline'))
          : UNKNOWN_RANGE,
      heldBounds(bounds, isOverCap)
    )
  }
  const share = (block: Block): UnitRange => {
    const own = [...known.values()].filter(({ caseId }) => caseId === block.planned.caseId)
    const rate = (side: keyof Block['runs']): number =>
      own.filter(({ defectId }) => block.runs[side].some((run) => detects(run, defectId))).length /
      own.length
    const delta = rate('candidate') - rate('baseline')
    return block.isComplete ? exactRange(delta) : UNKNOWN_RANGE
  }
  const casesWithDefects = new Set([...known.values()].map(({ caseId }) => caseId))
  return {
    exclusive: found.flatMap(({ defect, candidate }) =>
      candidate.length === 1 ? [{ ...defect, reviewerId: candidate[0] }] : []
    ),
    shared: found.flatMap(({ defect, candidate }) =>
      candidate.length > 1 ? [{ ...defect, reviewerIds: candidate }] : []
    ),
    added: found.flatMap((row) =>
      row.baseline.length === 0 && row.candidate.length > 0
        ? [{ ...row.defect, byExtraReviewer: row.candidate.some((id) => extra.includes(id)) }]
        : []
    ),
    missed: { baseline: missedBy('baseline'), candidate: missedBy('candidate') },
    falseAlarms: {
      baseline: countFindings('baseline', true),
      candidate: countFindings('candidate', true)
    },
    unresolved: {
      baseline: countFindings('baseline', false),
      candidate: countFindings('candidate', false)
    },
    plannedPairs: blocks.length,
    incompletePairs: blocks
      .filter(({ isComplete }) => !isComplete)
      .map(({ blockId, planned, repeat }) => ({ blockId, caseId: planned.caseId, repeat })),
    detection: effect(
      DETECTION,
      blocks.filter(({ planned }) => casesWithDefects.has(planned.caseId)),
      share
    ),
    cost: amountEffect(COST, 'costMicros'),
    time: amountEffect(TIME, 'elapsedMs')
  }
}

function detects({ findings }: ReviewerRun, defectId: string): boolean {
  return findings.some(
    (finding) => finding.defectId === defectId && finding.resolution === 'confirmed'
  )
}
