import { HOLDOUT_FLOOR } from '../dataset/family-partitions'
import { hasEnded, type JudgedExperiment } from './review-judgement'
import { comparePanels, type PanelComparison } from './panel-comparison'
import type { ReviewExperiment } from './review-store'
import {
  combineArms,
  scoreArm,
  type ArmMetrics,
  type Combination,
  type ScoredReview,
  type SpendTotal
} from './review-scoring'

export type ReviewResults = {
  arms: { armId: string; name: string; all: ArmMetrics; eligible: ArmMetrics | null }[]
  /** On the eligible cases, where every reviewer had the same chance. */
  combinations: Combination[]
  /** With three reviewers or more: what each later one adds to all of those before it. */
  panels: (PanelComparison & { added: { perCatch: { isEstimated: boolean } } })[]
  counts: { families: number; defects: number; controls: number }
  /** Too few cases for a claim. Good for trying things out. */
  exploratory: boolean
  ended: boolean
  /** Findings that wait for a person. Until there are none, precision can still change. */
  undecided: number
}

/** `totalSpend` calls every known charge reported. This says so when an agent only estimated one. */
export function withEstimates(
  total: SpendTotal,
  reviews: readonly ScoredReview[],
  armIds: readonly string[]
): SpendTotal {
  const isEstimated = reviews.some(
    ({ armId, ran, spend }) => ran && armIds.includes(armId) && spend?.quality === 'estimated'
  )
  return total.quality === 'reported' && isEstimated ? { ...total, quality: 'estimated' } : total
}

/** Reviews whose time nobody knows. Totals of time leave them out. */
export const unknownTimes = (reviews: readonly ScoredReview[]) =>
  reviews.filter(({ ran, durationMs }) => ran && durationMs === null).length

/** The same scoring for every partition, so results can be compared. */
export function reviewResults(
  experiment: ReviewExperiment,
  { cases, reviews, groups }: JudgedExperiment
): ReviewResults {
  const { arms, eligible } = experiment.plan
  const chosen = cases.filter((item) => item.eligible)
  const chosenIds = new Set(chosen.map(({ taskId }) => taskId))
  const eligibleReviews = reviews.filter(({ taskId }) => chosenIds.has(taskId))
  const of = (armId: string, list: typeof reviews) => list.filter((item) => item.armId === armId)
  const [baseline, ...others] = arms
  const counts = {
    families: new Set(cases.map(({ family }) => family)).size,
    defects: cases.filter(({ label }) => label === 'defect').length,
    controls: cases.filter(({ label }) => label === 'clean-control').length
  }
  const score = (list: typeof cases, own: typeof reviews, armId: string): ArmMetrics => {
    const metrics = scoreArm(list, of(armId, own))
    return { ...metrics, spend: withEstimates(metrics.spend, own, [armId]) }
  }
  const ended = hasEnded(experiment)
  const undecided = groups.filter(({ verdict }) => verdict === 'unresolved').length
  return {
    arms: arms.map(({ id, name }) => ({
      armId: id,
      name,
      all: score(cases, reviews, id),
      eligible: eligible ? score(chosen, eligibleReviews, id) : null
    })),
    combinations: baseline
      ? others.map(({ id }) => {
          const combined = combineArms(baseline.id, id, eligibleReviews)
          return {
            ...combined,
            addedSpend: withEstimates(combined.addedSpend, eligibleReviews, [id])
          }
        })
      : [],
    panels: arms.slice(2).map(({ id }, index) => {
      const smallerIds = arms.slice(0, index + 2).map((arm) => arm.id)
      const { smaller, larger, added, ...panel } = comparePanels(
        chosen,
        smallerIds,
        id,
        eligibleReviews,
        { ended, undecided }
      )
      const addedSpend = withEstimates(added.addedSpend, eligibleReviews, [id])
      const isEstimated = addedSpend.quality === 'estimated'
      const spendOf = (total: SpendTotal, armIds: string[]) =>
        withEstimates(total, eligibleReviews, armIds)
      return {
        ...panel,
        smaller: { ...smaller, spend: spendOf(smaller.spend, smallerIds) },
        larger: { ...larger, spend: spendOf(larger.spend, [...smallerIds, id]) },
        added: { ...added, addedSpend, perCatch: { ...added.perCatch, isEstimated } }
      }
    }),
    counts,
    exploratory:
      counts.families < HOLDOUT_FLOOR.families ||
      counts.defects < HOLDOUT_FLOOR.defects ||
      counts.controls < HOLDOUT_FLOOR.controls,
    ended,
    undecided
  }
}
