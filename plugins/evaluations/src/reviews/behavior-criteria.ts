import { toMeasuredEffect } from '../evidence/evaluation-verdict'
import type { EvaluationMetric } from '../evidence/evidence-records'
import type { MeanInterval } from '../evidence/mean-interval'
import type { BehaviorPlan } from './behavior-plan'
import type { PanelDoubt } from './panel-comparison'
import type { ReviewPlan } from './review-plan'
import type { Share } from './review-scoring'

/** A mean over the rounds that measured it. With any round missing, it can't decide anything. */
export type RoundMean = { value: number | null; measured: Share }

export type Criterion = {
  id: 'recall' | 'clean-false-positives' | 'time' | 'cost' | 'wrong-claims'
  /** In percentage points, minutes for each review, or percent. */
  limit: number
  value: number | null
  /** `open`: what was measured fits both sides of the limit. */
  result: 'met' | 'missed' | 'open' | 'not-measured'
}
export type NotJudged = 'scripted' | 'people' | 'recorded' | 'development'
export type Inconclusive =
  | Exclude<PanelDoubt, 'incomplete-rounds'>
  | 'erased-cases'
  | 'earlier-comparison'
  | 'few-families'
  | 'incomplete-reviews'
  | 'not-measured'
  | 'uncertain'
export type Promotion = { criteria: Criterion[] } & (
  | { outcome: 'not-judged'; reasons: NotJudged[] }
  | { outcome: 'inconclusive'; reasons: Inconclusive[] }
  | { outcome: 'regressed' | 'met'; reasons: [] }
)

export type PromotionEvidence = {
  doubts: readonly PanelDoubt[]
  /** With a round that both reviewers completed. */
  families: number
  erasedCases: number
  earlierComparisons: number
  /** Of the planned reviews, for the reviewer that finished fewer. */
  incompletePercent: number
  /** The second reviewer minus the first, as shares from -1 to 1. */
  recall: MeanInterval
  cleanFalsePositives: MeanInterval
  /** For each review, with all of the preparation. */
  addedMs: RoundMean
  addedCostPercent: RoundMean
  /** Of the claims by the second reviewer. */
  wrongClaims: Share
}

const MINUTE = 60_000
export const percentagePoints = (share: number | null) =>
  // Adding 0 keeps a rounded loss of nothing from being -0.
  share === null ? null : Number((share * 100).toFixed(1)) + 0

function shareMetric(
  id: string,
  direction: EvaluationMetric['direction'],
  points: number
): EvaluationMetric {
  return {
    id,
    unit: 'share',
    direction,
    tolerance: points / 100,
    limit: null,
    category: 'quality',
    range: { min: 0, max: 1 }
  }
}

function recallCriterion(recall: MeanInterval, limit: number): Criterion {
  const relation = (points: number) =>
    toMeasuredEffect(shareMetric('recall', 'maximize', points), recall, []).relation
  const [gained, compared] = [relation(limit), relation(0)]
  return {
    id: 'recall',
    limit,
    value: percentagePoints(recall.estimate),
    result:
      gained === 'unknown'
        ? 'not-measured'
        : gained === 'better'
          ? 'met'
          : compared === 'worse'
            ? 'missed'
            : 'open'
  }
}

function falsePositiveCriterion(alarms: MeanInterval, limit: number): Criterion {
  const { relation, noWorse } = toMeasuredEffect(
    shareMetric('clean-false-positives', 'minimize', limit),
    alarms,
    []
  )
  return {
    id: 'clean-false-positives',
    limit,
    value: percentagePoints(alarms.estimate),
    result:
      relation === 'unknown'
        ? 'not-measured'
        : noWorse
          ? 'met'
          : relation === 'worse'
            ? 'missed'
            : 'open'
  }
}

function atMost(id: Criterion['id'], value: number | null, limit: number): Criterion {
  return {
    id,
    limit,
    value,
    result: value === null ? 'not-measured' : value <= limit ? 'met' : 'missed'
  }
}

const whole = ({ value, measured }: RoundMean) => (measured.count === measured.of ? value : null)

function criteriaOf(
  promotion: BehaviorPlan['promotion'],
  { recall, cleanFalsePositives, addedMs, addedCostPercent, wrongClaims }: PromotionEvidence
): Criterion[] {
  const added = whole(addedMs)
  const { minRecallGain, maxCleanFalsePositiveRise, maxAddedMinutes } = promotion
  return [
    recallCriterion(recall, minRecallGain),
    falsePositiveCriterion(cleanFalsePositives, maxCleanFalsePositiveRise),
    atMost('time', added === null ? null : added / MINUTE, maxAddedMinutes),
    // Null means that cost decides nothing, which isn't the same as any cost will do.
    ...(promotion.maxAddedCostPercent === null
      ? []
      : [atMost('cost', whole(addedCostPercent), promotion.maxAddedCostPercent)]),
    atMost(
      'wrong-claims',
      wrongClaims.of === 0 ? null : (wrongClaims.count / wrongClaims.of) * 100,
      promotion.maxWrongClaims
    )
  ]
}

/** Whether the criteria that were fixed beforehand hold. Whatever it says changes no setting. */
export function judgePromotion(
  { cohort, promotion }: Pick<BehaviorPlan, 'cohort' | 'promotion'>,
  { runner, purpose }: { runner: ReviewPlan['runner']['kind']; purpose: ReviewPlan['purpose'] },
  evidence: PromotionEvidence
): Promotion {
  const criteria = criteriaOf(promotion, evidence)
  const notJudged: NotJudged[] = [
    ...(cohort !== 'agents' ? [cohort] : runner === 'recorded' ? ['recorded' as const] : []),
    ...(purpose === 'search' ? ['development' as const] : [])
  ]
  if (notJudged.length > 0) {
    return { outcome: 'not-judged', reasons: notJudged, criteria }
  }
  const has = (result: Criterion['result']) => criteria.some((item) => item.result === result)
  const doubts: [Inconclusive, boolean][] = [
    ['erased-cases', evidence.erasedCases > 0],
    ['earlier-comparison', purpose === 'shortlist' && evidence.earlierComparisons > 0],
    ['few-families', evidence.families < promotion.minFamilies],
    ['incomplete-reviews', evidence.incompletePercent > promotion.maxIncompletePercent],
    ['not-measured', has('not-measured')]
  ]
  const reasons: Inconclusive[] = [
    // The plan itself says how many incomplete reviews are too many.
    ...evidence.doubts.flatMap((doubt) => (doubt === 'incomplete-rounds' ? [] : [doubt])),
    ...doubts.flatMap(([doubt, applies]) => (applies ? [doubt] : []))
  ]
  if (reasons.length > 0) {
    return { outcome: 'inconclusive', reasons, criteria }
  }
  if (has('missed')) {
    return { outcome: 'regressed', reasons: [], criteria }
  }
  return has('open')
    ? { outcome: 'inconclusive', reasons: ['uncertain'], criteria }
    : { outcome: 'met', reasons: [], criteria }
}
