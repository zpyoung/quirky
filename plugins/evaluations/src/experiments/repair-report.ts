import type { EvaluationVerdict } from '../evidence/evaluation-verdict'
import {
  configurationDigest,
  decisionReason,
  type DecisionReason
} from '../evidence/evidence-records'
import { experimentArms, type FrozenPlan } from './experiment-plan'
import type { RepairStrategy } from './repair-policy'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

/** What an arm did. A step is one failed check, counted from 1. */
export type RepairTrial = {
  operationId: string
  failedChecks: number
  resetSteps: number[]
  /** From the independent check. Null when it gave no answer. */
  verifiedCorrect: boolean | null
}

/** Written by the evaluator after the arm has ended. */
export type RepairLabels = {
  stalls: { operationId: string; step: number; stalled: boolean }[]
  /** `rubricDigest` has to be the scoring revision the plan froze. */
  approaches: { operationId: string; rubricDigest: string; blinded: boolean; approach: string }[]
}

export type RepairStrategyReport = {
  armId: string
  strategy: RepairStrategy
  unnecessaryResets: number
  missedStalls: number
  helpfulResets: number
  /** Trials and steps that can't be judged. They support no claim either way. */
  unknown: number
  /** Cases it solved while every other strategy is known to have failed on each repeat. */
  solvedAlone: number
  diversity: {
    approaches: number
    /** Trials whose approach another strategy didn't take on the same case and repeat. */
    unlikeOthers: number
    rated: number
    unrated: number
  }
}

export function repairStrategyReport(
  frozen: FrozenPlan,
  trials: readonly RepairTrial[],
  labels: RepairLabels
): RepairStrategyReport[] {
  const { plan } = frozen
  const schedule = buildTrialSchedule(frozen)
  // two reports of one trial settle nothing, so neither is used
  const results = new Map(
    [...Map.groupBy(trials, ({ operationId }) => operationId)].flatMap(([id, reports]) =>
      reports.length === 1 ? [[id, reports[0]] as const] : []
    )
  )
  const trialIn = (blockId: string, armId: string): PlannedTrial | undefined =>
    schedule.find((entry) => entry.blockId === blockId && entry.armId === armId)
  const outcomeOf = (blockId: string, armId: string): boolean | null => {
    const planned = trialIn(blockId, armId)
    return (planned && results.get(planned.operationId)?.verifiedCorrect) ?? null
  }
  const solves = (caseId: string, armId: string): boolean | null => {
    const outcomes = schedule
      .filter((entry) => entry.caseId === caseId && entry.armId === armId)
      .map(({ blockId }) => outcomeOf(blockId, armId))
    return outcomes.includes(true) ? true : outcomes.includes(null) ? null : false
  }
  const approachOf = (operationId: string | undefined): string | null => {
    const ratings = new Set(
      labels.approaches
        .filter(
          (label) =>
            label.operationId === operationId &&
            label.blinded &&
            label.rubricDigest === plan.basis.scoring.digest
        )
        .map(({ approach }) => approach)
    )
    return ratings.size === 1 ? [...ratings][0] : null
  }
  const stalledAt = (operationId: string, step: number): boolean | null => {
    const found = labels.stalls.filter(
      (label) => label.operationId === operationId && label.step === step
    )
    // two labels that disagree settle nothing
    return new Set(found.map(({ stalled }) => stalled)).size === 1 ? found[0].stalled : null
  }

  return experimentArms(plan).flatMap(({ armId, strategy }) => {
    if (strategy === null) {
      return []
    }
    const own = schedule.filter((trial) => trial.armId === armId)
    const judged = own.map((trial) => judgeTrial(trial, results, stalledAt, outcomeOf, plan))
    const total = (key: keyof (typeof judged)[number]): number =>
      judged.reduce((sum, row) => sum + row[key], 0)
    const others = experimentArms(plan).filter((arm) => arm.armId !== armId)
    const rated = own.flatMap(({ operationId, blockId }) => {
      const approach = approachOf(operationId)
      return approach === null
        ? []
        : [
            {
              approach,
              isUnlike: others.some((arm) => {
                const other = approachOf(trialIn(blockId, arm.armId)?.operationId)
                return other !== null && other !== approach
              })
            }
          ]
    })
    return [
      {
        armId,
        strategy,
        unnecessaryResets: total('unnecessary'),
        missedStalls: total('missed'),
        helpfulResets: total('helpful'),
        unknown: total('unknown'),
        solvedAlone: plan.cases.filter(
          ({ caseId }) =>
            solves(caseId, armId) === true &&
            others.every((arm) => solves(caseId, arm.armId) === false)
        ).length,
        diversity: {
          approaches: new Set(rated.map(({ approach }) => approach)).size,
          unlikeOthers: rated.filter(({ isUnlike }) => isUnlike).length,
          rated: rated.length,
          unrated: own.length - rated.length
        }
      }
    ]
  })
}

function judgeTrial(
  { operationId, blockId }: PlannedTrial,
  results: ReadonlyMap<string, RepairTrial>,
  stalledAt: (operationId: string, step: number) => boolean | null,
  outcomeOf: (blockId: string, armId: string) => boolean | null,
  { baseline }: FrozenPlan['plan']
): { unnecessary: number; missed: number; helpful: number; unknown: number } {
  const trial = results.get(operationId)
  const isStep = (step: number): boolean =>
    Number.isInteger(step) && step >= 1 && step <= (trial?.failedChecks ?? 0)
  if (!trial?.resetSteps.every(isStep)) {
    return { unnecessary: 0, missed: 0, helpful: 0, unknown: 1 }
  }
  const steps = Array.from({ length: trial.failedChecks }, (_, index) => ({
    stalled: stalledAt(operationId, index + 1),
    isReset: trial.resetSteps.includes(index + 1)
  }))
  const count = (matches: (step: (typeof steps)[number]) => boolean): number =>
    steps.filter(matches).length
  const isTimelyReset = steps.some(({ stalled, isReset }) => stalled === true && isReset)
  const persistent = outcomeOf(blockId, baseline.armId)
  // a reset only gets credit when continuing is known to have failed
  const credit = !isTimelyReset
    ? false
    : trial.verifiedCorrect === false || persistent === true
      ? false
      : trial.verifiedCorrect === null || persistent === null
        ? null
        : true
  return {
    unnecessary: count(({ stalled, isReset }) => stalled === false && isReset),
    missed: count(({ stalled, isReset }) => stalled === true && !isReset),
    helpful: credit === true ? 1 : 0,
    unknown: count(({ stalled }) => stalled === null) + (credit === null ? 1 : 0)
  }
}

export type StrategyRecommendation = {
  armId: string
  /** Null when the evidence supports none of the three. */
  recommendation: 'retain' | 'trial' | 'reject' | null
  reasons: DecisionReason[]
}

/** The baseline stays the default until a live trial says otherwise. This only recommends. */
export function recommendStrategies(
  { plan, digest }: FrozenPlan,
  verdicts: readonly EvaluationVerdict[]
): StrategyRecommendation[] {
  // a rejection in a simulation says as little about the real strategy as a win does
  const rows = plan.candidates.map(({ armId, candidate }): StrategyRecommendation => {
    const id = configurationDigest(candidate.configuration)
    const matching = verdicts.filter(
      (verdict) => verdict.planDigest === digest && verdict.candidate.configurationDigest === id
    )
    if (matching.length !== 1) {
      const code = matching.length === 0 ? 'verdict_missing' : 'verdicts_conflict'
      return { armId, recommendation: null, reasons: [decisionReason(code, armId)] }
    }
    const [{ outcome, nature, reasons }] = matching
    return {
      armId,
      recommendation:
        nature === 'simulated' || outcome === 'inconclusive'
          ? null
          : outcome === 'rejected'
            ? 'reject'
            : 'trial',
      reasons
    }
  })
  const hasTrial = rows.some(({ recommendation }) => recommendation === 'trial')
  return [
    {
      armId: plan.baseline.armId,
      recommendation: 'retain',
      reasons: [decisionReason(hasTrial ? 'default_until_trial_ends' : 'no_supported_improvement')]
    },
    ...rows
  ]
}

/** Parallel exploration can only pay off when strategies solve different cases in different ways. */
export function parallelExplorationValue(report: readonly RepairStrategyReport[]): {
  worthInvestigating: boolean | null
  reasons: DecisionReason[]
} {
  const complementary = report.filter(({ solvedAlone }) => solvedAlone > 0)
  const isDiverse = report.some(({ diversity }) => diversity.unlikeOthers > 0)
  if (complementary.length > 1 && isDiverse) {
    return {
      worthInvestigating: true,
      reasons: complementary.map(({ armId }) => decisionReason('solves_cases_alone', armId))
    }
  }
  const open = report.filter(({ unknown, diversity }) => unknown > 0 || diversity.unrated > 0)
  return open.length > 0 || report.length === 0
    ? {
        worthInvestigating: null,
        reasons: open.map(({ armId }) => decisionReason('strategy_not_fully_judged', armId))
      }
    : {
        worthInvestigating: false,
        reasons: [
          decisionReason(
            complementary.length > 1
              ? 'strategies_take_the_same_approach'
              : 'strategies_solve_the_same_cases'
          )
        ]
      }
}
