import { behaviorReport, type BehaviorReport } from './behavior-report'
import { undecidedClaims, type JudgedBehavior } from './claim-judgement'
import { hasEnded, type JudgedExperiment } from './review-judgement'
import { caseCounts, comparePanels, isExploratory, type PanelComparison } from './panel-comparison'
import type { ReviewExperiment } from './review-store'
import {
  combineArms,
  scoreArm,
  type ArmMetrics,
  type Combination,
  type ScoredReview
} from './review-scoring'

export type ReviewResults = {
  arms: { armId: string; name: string; all: ArmMetrics; eligible: ArmMetrics | null }[]
  /** On the eligible cases, where every reviewer had the same chance. */
  combinations: Combination[]
  /** With three reviewers or more: what each later one adds to all of those before it. */
  panels: PanelComparison[]
  counts: { families: number; defects: number; controls: number }
  /** Too few cases for a claim. Good for trying things out. */
  exploratory: boolean
  ended: boolean
  /** Findings that wait for a person. Until there are none, precision can still change. */
  undecided: number
  /** Only with behaviour records: claims that wait for a person, once the findings are decided. */
  undecidedClaims?: number
  /** Beside the report, because it is about the project: replaying a plan adds one here only. */
  earlierComparisons?: number
  /** Null while anything is undecided. */
  behavior?: BehaviorReport | null
}

/** Reviews whose time nobody knows. Totals of time leave them out. */
export const unknownTimes = (reviews: readonly ScoredReview[]) =>
  reviews.filter(({ ran, durationMs }) => ran && durationMs === null).length

/** The same scoring for every partition, so results can be compared. */
export function reviewResults(
  experiment: ReviewExperiment,
  { cases, reviews, groups }: JudgedExperiment,
  behavior: JudgedBehavior | null = null
): ReviewResults {
  const { arms, eligible } = experiment.plan
  const chosen = cases.filter((item) => item.eligible)
  const chosenIds = new Set(chosen.map(({ taskId }) => taskId))
  const eligibleReviews = reviews.filter(({ taskId }) => chosenIds.has(taskId))
  const of = (armId: string, list: typeof reviews) => list.filter((item) => item.armId === armId)
  const [baseline, ...others] = arms
  const counts = caseCounts(cases)
  const ended = hasEnded(experiment)
  const undecided = groups.filter(({ verdict }) => verdict === 'unresolved').length
  const openClaims = behavior ? undecidedClaims(behavior).length : 0
  return {
    arms: arms.map(({ id, name }) => ({
      armId: id,
      name,
      all: scoreArm(cases, of(id, reviews)),
      eligible: eligible ? scoreArm(chosen, of(id, eligibleReviews)) : null
    })),
    combinations: baseline
      ? others.map(({ id }) => combineArms(baseline.id, id, eligibleReviews))
      : [],
    panels: arms.slice(2).map(({ id }, index) =>
      comparePanels(
        chosen,
        arms.slice(0, index + 2).map((arm) => arm.id),
        id,
        eligibleReviews,
        { ended, undecided }
      )
    ),
    counts,
    exploratory: isExploratory(counts),
    ended,
    undecided,
    ...(behavior && {
      undecidedClaims: openClaims,
      earlierComparisons: behavior.earlierComparisons,
      behavior:
        undecided + openClaims === 0
          ? behaviorReport(
              experiment.plan,
              { cases: chosen, reviews: eligibleReviews, ended },
              behavior
            )
          : null
    })
  }
}
