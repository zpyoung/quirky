import { experimentArms, type FrozenPlan, type RepairStrategy } from './experiment-plan'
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
export type StallLabel = { operationId: string; step: number; stalled: boolean }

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
}

export function repairStrategyReport(
  frozen: FrozenPlan,
  trials: readonly RepairTrial[],
  stalls: readonly StallLabel[]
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
  const stalledAt = (operationId: string, step: number): boolean | null => {
    const found = stalls.filter((label) => label.operationId === operationId && label.step === step)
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
        ).length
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
