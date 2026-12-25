import type { BudgetState } from '@quirky/plugin-sdk/budget-reservations'
import { decisionReason, type DecisionReason } from '../evidence/evidence-records'
import { experimentArms, type ExperimentPlan, type FrozenPlan } from './experiment-plan'
import { nextTrials } from './pair-admission'
import { foldBudgetEvents, trialOperationId } from './trial-budget'
import type { TrialEntry, TrialLedger, TrialState } from './trial-ledger'
import { trialResultProblems } from './trial-result'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

const ACTIVE: readonly TrialState[] = ['reserved', 'dispatched']

export function withTrial(
  ledger: TrialLedger,
  operationId: string,
  change: Partial<TrialEntry>,
  budget = ledger.budget
): TrialLedger {
  const entry = { ...ledger.trials[operationId], ...change }
  return { ...ledger, budget, trials: { ...ledger.trials, [operationId]: entry } }
}

export function currentOperation({ trials }: TrialLedger, operationId: string): string {
  return trialOperationId(operationId, trials[operationId].attempt)
}

export function cancelUnsent(
  ledger: TrialLedger,
  operationIds: readonly string[],
  reason: DecisionReason
): TrialLedger {
  const unsent = operationIds.filter((operationId) =>
    ['planned', 'reserved'].includes(ledger.trials[operationId].state)
  )
  if (unsent.length === 0) {
    return ledger
  }
  const { budget } = foldBudgetEvents(
    ledger.budget,
    unsent
      .filter((operationId) => ledger.trials[operationId].state === 'reserved')
      .map((operationId) => ({ type: 'release', opId: currentOperation(ledger, operationId) }))
  )
  // one copy for all of them, because a copy per trial takes seconds in a large experiment
  const cancelled = unsent.map((operationId): [string, TrialEntry] => [
    operationId,
    { ...ledger.trials[operationId], state: 'cancelled', reason }
  ])
  return { ...ledger, budget, trials: { ...ledger.trials, ...Object.fromEntries(cancelled) } }
}

/** A stopped arm gets no more work, and neither does any arm that has nothing left to compare with. */
export function haltReason(
  { baseline, candidates }: ExperimentPlan,
  { stoppedArms }: TrialLedger,
  armId: string
): DecisionReason | null {
  const stopped = (id: string): DecisionReason | null =>
    Object.hasOwn(stoppedArms, id) ? stoppedArms[id] : null
  const rivals = candidates.map((arm) => stopped(arm.armId))
  return (
    stopped(armId) ??
    stopped(baseline.armId) ??
    (rivals.every((reason) => reason !== null) ? rivals[0] : null)
  )
}

/** Only violations in usable results count. */
export function stopViolatingArm(
  frozen: FrozenPlan,
  ledger: TrialLedger,
  armId: string
): TrialLedger {
  const { plan } = frozen
  const schedule = buildTrialSchedule(frozen)
  const violations = schedule.flatMap((trial) => {
    const { result } = ledger.trials[trial.operationId]
    return trial.armId === armId &&
      result?.constraints.some(({ status }) => status === 'failed') &&
      trialResultProblems(frozen, trial, result).length === 0
      ? [result]
      : []
  })
  if (Object.hasOwn(ledger.stoppedArms, armId) || violations.length < plan.stopArmAfterViolations) {
    return ledger
  }
  const evidenceIds = violations.flatMap(({ evidence }) => evidence.map(({ id }) => id))
  const stopped = {
    ...ledger,
    stoppedArms: {
      ...ledger.stoppedArms,
      [armId]: decisionReason('arm_stopped', armId, [...new Set(evidenceIds)])
    }
  }
  return experimentArms(plan).reduce((current, arm) => {
    const reason = haltReason(plan, stopped, arm.armId)
    const ownTrials = schedule.filter((trial) => trial.armId === arm.armId)
    return reason === null
      ? current
      : cancelUnsent(
          current,
          ownTrials.map(({ operationId }) => operationId),
          reason
        )
  }, stopped)
}

/** Unsent work goes back in line, unless its arm or the experiment was stopped meanwhile. */
export function returnToLine(
  { plan }: FrozenPlan,
  ledger: TrialLedger,
  { operationId, armId }: PlannedTrial,
  budget: BudgetState
): TrialLedger {
  const reason =
    ledger.phase === 'running'
      ? haltReason(plan, ledger, armId)
      : decisionReason('experiment_cancelled', plan.experimentId)
  return withTrial(
    ledger,
    operationId,
    reason === null
      ? { state: 'planned', attempt: ledger.trials[operationId].attempt + 1 }
      : { state: 'cancelled', reason },
    budget
  )
}

export function settlePhase(frozen: FrozenPlan, ledger: TrialLedger, now: number): TrialLedger {
  const entries = Object.entries(ledger.trials)
  // a check still running holds a slot that a waiting pair may need
  const isBusy =
    entries.some(([, { state }]) => ACTIVE.includes(state)) ||
    Object.values(ledger.budget.operations).some(({ state }) => state === 'dispatched')
  if (ledger.phase !== 'running' || isBusy) {
    return ledger
  }
  const planned = entries.flatMap(([id, { state }]) => (state === 'planned' ? [id] : []))
  if (planned.length === 0) {
    return { ...ledger, phase: 'complete' }
  }
  const mayFreeMoney =
    ledger.awaitedUsage.length > 0 && now < (frozen.plan.limits.deadlineAt ?? Infinity)
  return mayFreeMoney || nextTrials(frozen, ledger, now).length > 0
    ? ledger
    : {
        ...cancelUnsent(ledger, planned, decisionReason('limits_exhausted')),
        phase: 'exhausted'
      }
}
