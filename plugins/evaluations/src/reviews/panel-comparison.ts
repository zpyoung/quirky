import { HOLDOUT_FLOOR } from '../dataset/family-partitions'
import { descriptiveMeanInterval, type DescriptiveInterval } from '../evidence/mean-interval'
import { exactRange, familyUnits, UNKNOWN_RANGE, type UnitRange } from '../evidence/unit-range'
import { costPerSuccess, type CostPerSuccess } from '../outcomes/outcome-report'
import { estimateShare, type ShareEstimate } from '../verification/share-interval'
import {
  catches,
  combineArms,
  isClean,
  share,
  targets,
  totalSpend,
  type Combination,
  type ScoredCase,
  type ScoredReview,
  type Share,
  type SpendTotal
} from './review-scoring'

export type PanelDoubt = 'small-sample' | 'incomplete-rounds' | 'undecided' | 'not-ended'
type PanelQuality = {
  size: number
  /** Defects caught, once for every round. */
  recall: Share
  cleanFalsePositives: Share
  falseAlarms: number
  spend: SpendTotal
}
type Amount = Pick<DescriptiveInterval, 'estimate' | 'low' | 'high' | 'units' | 'exactUnits'>
type AddedPerRound = {
  /**
   * What the added reviewer cost in a round that everyone completed, averaged by issue family. Null
   * without a known charge, or with charges in several currencies.
   */
  cost: (Amount & { currency: string; quality: 'reported' | 'estimated' }) | null
  timeMs: Amount
}
type PanelGroup = {
  /** Null when nobody recorded it. */
  taskClass: NonNullable<ScoredCase['taskClass']> | null
  risk: NonNullable<ScoredCase['risk']> | null
  counts: PanelComparison['counts']
  smaller: Pick<PanelQuality, 'recall' | 'falseAlarms'>
  larger: Pick<PanelQuality, 'recall' | 'falseAlarms'>
  onlyAdded: ShareEstimate
  perRound: AddedPerRound
  doubts: PanelDoubt[]
}
export type PanelComparison = {
  smallerIds: string[]
  addedId: string
  /** What was compared: only rounds that everyone in the larger panel completed. */
  counts: { families: number; defects: number; controls: number }
  smaller: PanelQuality
  larger: PanelQuality
  added: Pick<
    Combination,
    'pairs' | 'addedCatches' | 'addedFalseAlarms' | 'addedTimeMs' | 'addedSpend'
  > & {
    /** Of the defects compared, those that only the added reviewer ever caught. */
    onlyAdded: ShareEstimate
    /** Estimated also when other charges are unknown, which the total can't say. */
    perCatch: CostPerSuccess & { isEstimated: boolean }
    perRound: AddedPerRound
  }
  /** With any of these, neither panel can be called better. */
  doubts: PanelDoubt[]
  /** The same for each kind of work and its risk, because an average can hide a loss in one. */
  groups: PanelGroup[]
}
type PanelCase = ScoredCase & { family: string }
type PanelResult = Omit<PanelComparison, 'groups'>

const PANEL = 'panel'
const roundOf = ({ taskId, repeat }: ScoredReview) => `${taskId}\0${repeat}`

/** Several reviewers as one: a round counts when all of them finished, and an objection once. */
function joinReviewers(
  armIds: readonly string[],
  reviews: readonly ScoredReview[]
): ScoredReview[] {
  const rounds = new Map<string, ScoredReview[]>()
  for (const review of reviews.filter(({ armId }) => armIds.includes(armId))) {
    rounds.set(roundOf(review), [...(rounds.get(roundOf(review)) ?? []), review])
  }
  return [...rounds.values()].flatMap((round) => {
    const [first] = round
    const complete =
      round.length === armIds.length && round.every(({ outcome }) => outcome === 'completed')
    return first
      ? [
          {
            ...first,
            armId: PANEL,
            outcome: complete ? ('completed' as const) : ('incomplete' as const),
            findings: round.flatMap(({ findings }) => findings)
          }
        ]
      : []
  })
}

export const caseCounts = (cases: readonly (ScoredCase & { family: string })[]) => ({
  families: new Set(cases.map(({ family }) => family)).size,
  defects: cases.filter(({ label }) => label === 'defect').length,
  controls: cases.filter(({ label }) => label === 'clean-control').length
})

/** Too few cases for a claim. Good for trying things out. */
export const isExploratory = ({ families, defects, controls }: ReturnType<typeof caseCounts>) =>
  families < HOLDOUT_FLOOR.families ||
  defects < HOLDOUT_FLOOR.defects ||
  controls < HOLDOUT_FLOOR.controls

/** `counts` are of the cases with a round that everybody completed. */
export function comparisonDoubts(
  counts: ReturnType<typeof caseCounts>,
  pairs: Share,
  state: { ended: boolean; undecided: number }
): PanelDoubt[] {
  const doubts: [PanelDoubt, boolean][] = [
    ['small-sample', isExploratory(counts)],
    ['incomplete-rounds', pairs.count < pairs.of],
    ['undecided', state.undecided > 0],
    ['not-ended', !state.ended]
  ]
  return doubts.flatMap(([doubt, applies]) => (applies ? [doubt] : []))
}

/** One value for each issue family, because repeats and variants of one issue aren't independent. */
function meanByFamily(rounds: readonly { familyId: string; range: UnitRange }[]): Amount {
  const { method: _, ...amount } = descriptiveMeanInterval(familyUnits(rounds), 0.025)
  return amount
}

function addedPerRound(
  cases: ReadonlyMap<string, PanelCase>,
  rounds: readonly ScoredReview[]
): AddedPerRound {
  const amounts = (rangeOf: (review: ScoredReview) => UnitRange) =>
    rounds.map((review) => ({
      familyId: cases.get(review.taskId)?.family ?? review.taskId,
      range: rangeOf(review)
    }))
  const currencies = new Set(rounds.flatMap(({ spend }) => spend?.currency ?? []))
  const [currency] = currencies
  return {
    cost:
      currency !== undefined && currencies.size === 1
        ? {
            currency,
            quality: rounds.some(({ spend }) => spend?.quality === 'estimated')
              ? 'estimated'
              : 'reported',
            ...meanByFamily(
              amounts(({ spend }) => (spend ? exactRange(Number(spend.micros)) : UNKNOWN_RANGE))
            )
          }
        : null,
    timeMs: meanByFamily(
      amounts(({ durationMs }) => (durationMs === null ? UNKNOWN_RANGE : exactRange(durationMs)))
    )
  }
}

/** What one more reviewer adds to those before it, on the same inputs. */
export function comparePanels(
  cases: readonly PanelCase[],
  smallerIds: readonly string[],
  addedId: string,
  reviews: readonly ScoredReview[],
  state: { ended: boolean; undecided: number }
): PanelComparison {
  const groups = Map.groupBy(cases, ({ taskClass, risk }) => `${taskClass}/${risk}`)
  return {
    ...comparePanel(cases, smallerIds, addedId, reviews, state),
    groups: [...groups.values()].map((own): PanelGroup => {
      const taskIds = new Set(own.map(({ taskId }) => taskId))
      const { counts, smaller, larger, added, doubts } = comparePanel(
        own,
        smallerIds,
        addedId,
        reviews.filter(({ taskId }) => taskIds.has(taskId)),
        state
      )
      const quality = ({ recall, falseAlarms }: PanelQuality) => ({ recall, falseAlarms })
      return {
        taskClass: own[0].taskClass ?? null,
        risk: own[0].risk ?? null,
        counts,
        smaller: quality(smaller),
        larger: quality(larger),
        onlyAdded: added.onlyAdded,
        perRound: added.perRound,
        doubts
      }
    })
  }
}

function comparePanel(
  cases: readonly PanelCase[],
  smallerIds: readonly string[],
  addedId: string,
  reviews: readonly ScoredReview[],
  state: { ended: boolean; undecided: number }
): PanelResult {
  const known = new Map(cases.map((item) => [item.taskId, item]))
  const largerIds = [...smallerIds, addedId]
  const larger = joinReviewers(largerIds, reviews).filter(({ outcome }) => outcome === 'completed')
  const matched = new Set(larger.map(roundOf))
  const smaller = joinReviewers(smallerIds, reviews)
  const compared = cases.filter(({ taskId }) => larger.some((round) => round.taskId === taskId))
  const { pairs, addedCatches, addedFalseAlarms, addedTimeMs, addedSpend, uniqueDefects } =
    combineArms(PANEL, addedId, [...smaller, ...reviews.filter(({ armId }) => armId === addedId)])
  const counts = caseCounts(compared)
  const quality = (armIds: readonly string[], rounds: readonly ScoredReview[]): PanelQuality => {
    const clean = rounds.filter((round) => isClean(known, round))
    return {
      size: armIds.length,
      recall: share(rounds.flatMap((round) => catches(known, round))),
      cleanFalsePositives: share(clean.map((round) => targets(round, 'false-alarm').size > 0)),
      falseAlarms: rounds.reduce((sum, round) => sum + targets(round, 'false-alarm').size, 0),
      spend: totalSpend(reviews.filter(({ armId }) => armIds.includes(armId)))
    }
  }
  return {
    smallerIds: [...smallerIds],
    addedId,
    counts,
    smaller: quality(
      smallerIds,
      smaller.filter((round) => matched.has(roundOf(round)))
    ),
    larger: quality(largerIds, larger),
    added: {
      pairs,
      addedCatches,
      addedFalseAlarms,
      addedTimeMs,
      addedSpend,
      // Defects and not rounds, because repeats of one defect are not separate evidence.
      onlyAdded: estimateShare({
        count: uniqueDefects,
        of: compared.reduce((sum, { defects }) => sum + defects.length, 0)
      }),
      perCatch: {
        ...costPerSuccess(
          { ...addedSpend, priced: 0, unpriced: 0 },
          { confirmed: uniqueDefects, failed: 0, pending: 0, unknown: state.undecided }
        ),
        isEstimated: reviews.some(
          ({ armId, spend }) => armId === addedId && spend?.quality === 'estimated'
        )
      },
      perRound: addedPerRound(
        known,
        reviews.filter((review) => review.armId === addedId && matched.has(roundOf(review)))
      )
    },
    doubts: comparisonDoubts(counts, pairs, state)
  }
}
