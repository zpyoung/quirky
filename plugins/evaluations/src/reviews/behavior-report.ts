import type { CaseBehavior, ExpectedChange } from '../dataset/evaluation-case'
import { boundedDeltaInterval, type MeanInterval } from '../evidence/mean-interval'
import {
  exactRange,
  familyUnits,
  subtractRanges,
  UNKNOWN_RANGE,
  type UnitRange
} from '../evidence/unit-range'
import { estimateShare, type ShareEstimate } from '../verification/share-interval'
import {
  judgePromotion,
  percentagePoints,
  type Promotion,
  type RoundMean
} from './behavior-criteria'
import type { BehaviorPlan } from './behavior-plan'
import type { BehaviorRecord } from './behavior-record'
import type { JudgedBehavior, JudgedClaim } from './claim-judgement'
import { caseCounts, comparisonDoubts } from './panel-comparison'
import type { DefectConfirmation, JudgedCase } from './review-judgement'
import type { ReviewPlan, ReviewerArm } from './review-plan'
import {
  catches,
  combineArms,
  isClean,
  scoreArm,
  share,
  targets,
  type ArmMetrics,
  type ScoredReview,
  type Share
} from './review-scoring'
import { recordSection } from './reviewer-brief'

/** The error allowed at each end, for an interval of 95%. */
const TAIL = 0.025
const WITHDRAWN = 'withdrawn'
const CATEGORIES = [
  'retry-policy',
  'exception-handling',
  'ipc-dispatch',
  'clean-refactor',
  'false-objection',
  'other',
  WITHDRAWN
] as const

type Shares = Pick<ArmMetrics, 'planned' | 'completed' | 'notRun' | 'incomplete'> & {
  recall: ShareEstimate
  precision: ShareEstimate
  cleanFalsePositives: ShareEstimate
}
type ArmBehavior = Shares & {
  armId: string
  name: string
  /** A claim counts once for each review that made it. */
  claims: { supported: number; inferred: number; wrong: number }
  /** For every completed review, what became of each expected change of its case. */
  changes: { covered: number; misstated: number; omitted: number; of: number }
  /** Null when no review reported them. `reported` says how many did. */
  tokens: { input: number | null; output: number | null; reported: Share }
}
/** Of the rounds that both reviewers completed. */
type Exchanged = {
  pairs: Share
  gainedDefects: number
  lostDefects: number
  addedFalseAlarms: number
  avoidedFalseAlarms: number
}
/** In percentage points, the second reviewer minus the first. */
type Difference = { estimate: number | null; low: number | null; high: number | null }

export type BehaviorReport = {
  cohort: BehaviorPlan['cohort']
  /** Known defects by how they were confirmed, and those that a decision added as unknown. */
  defects: Record<DefectConfirmation, number>
  erasedCases: number
  records: {
    comparer: string
    extractorVersion: number
    /** Cases that still have a record. */
    cases: Share
    /** Expected changes that a record states, whatever the reviewers said. */
    coverage: Share
    /** What the records add to the instructions of the second reviewer. */
    characters: { total: number; largest: number }
    /** Once for each case. */
    preparation: { ms: number; measured: number; missing: number }
  }
  arms: ArmBehavior[]
  categories: ({
    /** `withdrawn` for erased cases, whose category is gone with their answers. */
    category: CaseBehavior['category'] | typeof WITHDRAWN
    cases: number
    arms: (Shares & { armId: string })[]
  } & Exchanged)[]
  paired: Exchanged & {
    recall: Difference
    cleanFalsePositives: Difference
    /** Means for one review. */
    addedMs: { review: RoundMean; withPreparation: RoundMean }
    addedTokens: { input: RoundMean; output: RoundMean }
    addedCost: {
      currency: string | null
      micros: RoundMean
      percent: RoundMean
      /** Set when at least one of the charges is an estimate. */
      quality?: 'estimated'
    }
  }
  promotion: Promotion
}

type Reviewed = { cases: readonly JudgedCase[]; reviews: readonly ScoredReview[]; ended: boolean }
type Round = { about: JudgedCase; first: ScoredReview; second: ScoredReview }

const isComplete = ({ outcome }: ScoredReview) => outcome === 'completed'
const ofArm = (reviews: readonly ScoredReview[], { id }: ReviewerArm) =>
  reviews.filter(({ armId }) => armId === id)
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0)

/** Repeats of one case aren't separate evidence, so they don't make the interval narrower. */
const estimateRepeated = ({ count, of }: Share, repeats: number): ShareEstimate => ({
  count,
  of,
  interval: estimateShare({ count: count / repeats, of: of / repeats }).interval
})

function shares(
  cases: readonly JudgedCase[],
  reviews: readonly ScoredReview[],
  repeats: number
): Shares {
  const { planned, completed, notRun, incomplete, ...metrics } = scoreArm(cases, reviews)
  return {
    planned,
    completed,
    notRun,
    incomplete,
    recall: estimateRepeated(metrics.recall, repeats),
    precision: estimateRepeated(metrics.precision, repeats),
    cleanFalsePositives: estimateRepeated(metrics.cleanFalsePositives, repeats)
  }
}

function changesOf(
  cases: readonly JudgedCase[],
  completed: readonly ScoredReview[],
  claims: readonly JudgedClaim[]
): ArmBehavior['changes'] {
  const states = completed.flatMap(({ taskId, armId, repeat }) => {
    const made = claims.filter(
      (claim) =>
        claim.taskId === taskId &&
        claim.reports.some((report) => report.armId === armId && report.repeat === repeat)
    )
    const expected = cases.find((item) => item.taskId === taskId)?.behavior?.expected ?? []
    return expected.map(({ id }) => {
      const about = made.filter(({ expectedIds }) => expectedIds.includes(id))
      return about.some(({ verdict }) => verdict === 'supported' || verdict === 'inferred')
        ? 'covered'
        : about.length > 0
          ? 'misstated'
          : 'omitted'
    })
  })
  const count = (state: (typeof states)[number]) => states.filter((item) => item === state).length
  return {
    covered: count('covered'),
    misstated: count('misstated'),
    omitted: count('omitted'),
    of: states.length
  }
}

function armBehavior(
  arm: ReviewerArm,
  repeats: number,
  { cases, reviews }: Reviewed,
  claims: readonly JudgedClaim[]
): ArmBehavior {
  const own = ofArm(reviews, arm)
  const made = claims.flatMap(({ verdict, reports }) =>
    reports.filter(({ armId }) => armId === arm.id).map(() => verdict)
  )
  const said = (verdict: JudgedClaim['verdict']) => made.filter((item) => item === verdict).length
  const ran = own.filter((review) => review.ran)
  const tokens = ran.flatMap((review) => review.tokens ?? [])
  const total = (kind: 'input' | 'output') =>
    tokens.length === 0 ? null : sum(tokens.map((used) => used[kind]))
  return {
    armId: arm.id,
    name: arm.name,
    ...shares(cases, own, repeats),
    claims: { supported: said('supported'), inferred: said('inferred'), wrong: said('wrong') },
    changes: changesOf(cases, own.filter(isComplete), claims),
    tokens: {
      input: total('input'),
      output: total('output'),
      reported: { count: tokens.length, of: ran.length }
    }
  }
}

/** Whether a record states an expected change: its kind, or a claim it inferred, at that place. */
export function isRecorded(record: BehaviorRecord, { recordedAs }: ExpectedChange): boolean {
  return recordedAs.some(({ kind, path, symbol }) =>
    record.changes.some(
      (change) =>
        (change.kind === kind || change.inferred.some(({ claim }) => claim === kind)) &&
        [change.capability, change.before?.site, change.after?.site].some(
          (site) => site?.path === path && site.symbol === symbol
        )
    )
  )
}

/** How much the records of these cases hold, and what making them took. */
export function recordAmounts(
  inputs: readonly string[],
  records: JudgedBehavior['records']
): Pick<BehaviorReport['records'], 'cases' | 'characters' | 'preparation'> {
  const entries = inputs.flatMap((input) => records.get(input) ?? [])
  const sizes = entries.map(({ answer }) => recordSection(answer).length)
  const times = entries.flatMap(({ preparedMs }) => preparedMs ?? [])
  return {
    cases: { count: entries.length, of: inputs.length },
    characters: { total: sum(sizes), largest: Math.max(0, ...sizes) },
    preparation: { ms: sum(times), measured: times.length, missing: inputs.length - times.length }
  }
}

function recordTotals(
  { comparer, extractorVersion }: BehaviorPlan['records'],
  cases: readonly JudgedCase[],
  records: JudgedBehavior['records']
): BehaviorReport['records'] {
  return {
    comparer,
    extractorVersion,
    ...recordAmounts(
      cases.map(({ inputDigest }) => inputDigest),
      records
    ),
    coverage: share(
      cases.flatMap(({ inputDigest, behavior }) => {
        const answer = records.get(inputDigest)?.answer
        return (behavior?.expected ?? []).map(
          (change) => answer !== undefined && isRecorded(answer, change)
        )
      })
    )
  }
}

function exchanged(
  [first, second]: readonly [ReviewerArm, ReviewerArm],
  reviews: readonly ScoredReview[]
): Exchanged {
  const added = combineArms(first.id, second.id, reviews)
  const removed = combineArms(second.id, first.id, reviews)
  return {
    pairs: added.pairs,
    gainedDefects: added.addedCatches,
    lostDefects: removed.addedCatches,
    addedFalseAlarms: added.addedFalseAlarms,
    avoidedFalseAlarms: removed.addedFalseAlarms
  }
}

/** Every planned round, in an order that the random one can't change. */
function roundsOf(
  [first, second]: readonly [ReviewerArm, ReviewerArm],
  { cases, reviews }: Reviewed
): Round[] {
  const byContent = [...cases].sort(
    (a, b) =>
      a.family.localeCompare(b.family) ||
      a.title.localeCompare(b.title) ||
      a.label.localeCompare(b.label)
  )
  return byContent.flatMap((about) => {
    const own = reviews.filter(({ taskId }) => taskId === about.taskId)
    return ofArm(own, first)
      .sort((a, b) => a.repeat - b.repeat)
      .flatMap((review) => {
        const other = ofArm(own, second).find(({ repeat }) => repeat === review.repeat)
        return other ? [{ about, first: review, second: other }] : []
      })
  })
}

/** One value for each family. A round that somebody didn't finish could have ended either way. */
function difference(
  rounds: readonly Round[],
  valueOf: (review: ScoredReview, about: JudgedCase) => UnitRange
): MeanInterval {
  const units = familyUnits(
    rounds.map(({ about, first, second }) => ({
      familyId: about.family,
      range:
        isComplete(first) && isComplete(second)
          ? subtractRanges(valueOf(second, about), valueOf(first, about))
          : UNKNOWN_RANGE
    }))
  )
  return boundedDeltaInterval(units, 1, TAIL)
}

const inPoints = ({ estimate, low, high }: MeanInterval): Difference => ({
  estimate: percentagePoints(estimate),
  low: percentagePoints(low),
  high: percentagePoints(high)
})

function meanOver(rounds: readonly Round[], valueOf: (round: Round) => number | null): RoundMean {
  const values = rounds.flatMap((round) => valueOf(round) ?? [])
  return {
    value: values.length === 0 ? null : sum(values) / values.length,
    measured: { count: values.length, of: rounds.length }
  }
}

function addedCost(rounds: readonly Round[]): BehaviorReport['paired']['addedCost'] {
  const priced = rounds.flatMap(({ first, second }) =>
    first.spend && second.spend ? [{ first: first.spend, second: second.spend }] : []
  )
  const currencies = new Set(priced.flatMap((pair) => [pair.first.currency, pair.second.currency]))
  const [currency = null] = currencies
  // Amounts in two currencies can't be added, so none of them was measured.
  const usable = currencies.size === 1 ? priced : []
  const total = (side: 'first' | 'second') => sum(usable.map((pair) => Number(pair[side].micros)))
  const [before, after] = [total('first'), total('second')]
  const measured = { count: usable.length, of: rounds.length }
  const isEstimated = usable.some(({ first, second }) => first.quality ?? second.quality)
  return {
    currency: usable.length > 0 ? currency : null,
    micros: {
      value: usable.length > 0 ? Math.round((after - before) / usable.length) : null,
      measured
    },
    percent: { value: before > 0 ? ((after - before) / before) * 100 : null, measured },
    ...(isEstimated && { quality: 'estimated' })
  }
}

const subtract = (second: number | null | undefined, first: number | null | undefined) =>
  typeof second === 'number' && typeof first === 'number' ? second - first : null

/** What the records changed, with every denominator. Call it once nothing is undecided. */
export function behaviorReport(
  { arms, repeats, runner, purpose }: ReviewPlan,
  reviewed: Reviewed,
  { settings, claims, records, earlierComparisons }: JudgedBehavior
): BehaviorReport {
  const [first, second] = arms
  if (!first || !second) {
    throw new Error('A comparison with behaviour records has two reviewers')
  }
  const pair = [first, second] as const
  const { cases, reviews, ended } = reviewed
  const known = new Map(cases.map((item) => [item.taskId, item]))
  const made = claims.filter(({ taskId }) => known.has(taskId))
  const erasedCases = cases.filter(({ isErased }) => isErased).length

  const rounds = roundsOf(pair, reviewed)
  const completed = rounds.filter((round) => isComplete(round.first) && isComplete(round.second))
  // An erased case keeps its label, so its rounds stay in the comparison as unknown.
  const withDefects = rounds.filter(
    ({ about }) => about.label === 'defect' || about.defects.length > 0
  )
  const recall = difference(withDefects, (review) => {
    const caught = share(catches(known, review))
    return caught.of === 0 ? UNKNOWN_RANGE : exactRange(caught.count / caught.of)
  })
  const cleanFalsePositives = difference(
    // Also an erased one, whose reviews are incomplete.
    rounds.filter(({ first: review }) => isClean(known, review)),
    (review) => exactRange(targets(review, 'false-alarm').size > 0 ? 1 : 0)
  )
  const preparedMs = ({ about }: Round) => records.get(about.inputDigest)?.preparedMs
  const reviewMs = (round: Round) => subtract(round.second.durationMs, round.first.durationMs)
  const withPreparation = meanOver(completed, (round) => {
    const [added, prepared] = [reviewMs(round), preparedMs(round)]
    return added === null || typeof prepared !== 'number' ? null : added + prepared
  })
  const cost = addedCost(completed)
  const tokensOf = (kind: 'input' | 'output') =>
    meanOver(completed, (round) =>
      subtract(round.second.tokens?.[kind], round.first.tokens?.[kind])
    )

  const armRows = arms.map((arm) => armBehavior(arm, repeats, reviewed, made))
  const said = armRows[1]?.claims ?? { supported: 0, inferred: 0, wrong: 0 }
  const compared = caseCounts([...new Set(completed.map(({ about }) => about))])
  const pairs = { count: completed.length, of: rounds.length }

  const categoryOf = ({ isErased, behavior }: JudgedCase) =>
    isErased ? WITHDRAWN : (behavior?.category ?? 'other')
  const groups = Map.groupBy(cases, categoryOf)
  const defects = (confirmation: DefectConfirmation) =>
    cases.reduce(
      (count, item) =>
        count +
        item.defects.filter(
          ({ known: isKnown }) => (isKnown ? item.confirmation : 'unknown') === confirmation
        ).length,
      0
    )
  return {
    cohort: settings.cohort,
    defects: {
      reproduced: defects('reproduced'),
      'later-fix': defects('later-fix'),
      unknown: defects('unknown')
    },
    erasedCases,
    records: recordTotals(settings.records, cases, records),
    arms: armRows,
    categories: CATEGORIES.flatMap((category) => {
      const members = groups.get(category)
      if (!members) {
        return []
      }
      const ids = new Set(members.map(({ taskId }) => taskId))
      const own = reviews.filter(({ taskId }) => ids.has(taskId))
      return [
        {
          category,
          cases: members.length,
          arms: arms.map((arm) => ({
            armId: arm.id,
            ...shares(members, ofArm(own, arm), repeats)
          })),
          ...exchanged(pair, own)
        }
      ]
    }),
    paired: {
      ...exchanged(pair, reviews),
      recall: inPoints(recall),
      cleanFalsePositives: inPoints(cleanFalsePositives),
      addedMs: { review: meanOver(completed, reviewMs), withPreparation },
      addedTokens: { input: tokensOf('input'), output: tokensOf('output') },
      addedCost: cost
    },
    promotion: judgePromotion(
      settings,
      { runner: runner.kind, purpose },
      {
        doubts: comparisonDoubts(compared, pairs, { ended, undecided: 0 }),
        families: compared.families,
        erasedCases,
        earlierComparisons,
        incompletePercent: Math.max(
          ...armRows.map((arm) => ((arm.planned - arm.completed) / Math.max(1, arm.planned)) * 100)
        ),
        recall,
        cleanFalsePositives,
        addedMs: withPreparation,
        addedCostPercent: cost.percent,
        wrongClaims: { count: said.wrong, of: said.supported + said.inferred + said.wrong }
      }
    )
  }
}
