import { experimentArms, type FrozenPlan } from './experiment-plan'
import { canPayForBlock, foldBudgetEvents, trialOperation } from './trial-budget'
import type { TrialLedger } from './trial-ledger'
import { buildTrialSchedule, type PlannedTrial } from './trial-schedule'

/**
 * Trials that may be reserved now, in order. Started pairs come first, and a new one is opened only
 * when every level can pay for all of it.
 */
export function nextTrials(frozen: FrozenPlan, ledger: TrialLedger, now: number): PlannedTrial[] {
  const { plan } = frozen
  const { deadlineAt, experiment } = plan.limits
  if (ledger.phase !== 'running') {
    return []
  }
  const blocks = Map.groupBy(buildTrialSchedule(frozen), ({ blockId }) => blockId)
  const isPlanned = ({ operationId }: PlannedTrial): boolean =>
    ledger.trials[operationId].state === 'planned'
  const isStarted = (trials: readonly PlannedTrial[]): boolean =>
    trials.some(({ operationId }) => {
      const { state, attempt } = ledger.trials[operationId]
      return attempt > 1 || !(state === 'planned' || state === 'cancelled')
    })
  let { budget } = ledger
  const ready: PlannedTrial[] = []
  const take = (trials: readonly PlannedTrial[]): PlannedTrial[] =>
    trials.filter((trial) => {
      const { attempt } = ledger.trials[trial.operationId]
      const step = foldBudgetEvents(budget, [
        { type: 'reserve', operation: trialOperation(frozen, trial, attempt), now }
      ])
      budget = step.budget
      if (step.refusal === null) {
        ready.push(trial)
      }
      return step.refusal !== null
    })
  const all = [...blocks.values()]
  let owed = take(all.filter(isStarted).flatMap((trials) => trials.filter(isPlanned)))
  const rounds = Math.ceil(experimentArms(plan).length / experiment.concurrency)
  const canFinish = deadlineAt === null || now + rounds * plan.trialTimeoutMs <= deadlineAt
  for (const trials of canFinish ? all.filter((block) => !isStarted(block)) : []) {
    const block = trials.filter(isPlanned)
    if (block.length === 0) {
      continue
    }
    if (!canPayForBlock(plan, budget, block, owed)) {
      break
    }
    const waiting = take(block)
    if (waiting.length === block.length) {
      break
    }
    owed = [...owed, ...waiting]
  }
  return ready
}
