import type { LoopErrorCode, LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { AdaptiveLoopOperations } from './adaptive-loop-operations'
import { requireAdaptiveLoop } from './adaptive-loop-lookup'
import type { LoopAgentPane } from './loop-adaptive-columns'
import { MICROS_PER_DOLLAR } from '../../shared/fork-loops/loop-budget-terms'
import type { LoopAttemptRecorder } from './loop-attempt-recording'
import { loopBudgetReport } from './loop-budget-accounting'
import type { LoopBudgetLedger, LoopSessionReader } from './loop-budget-ledger'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'
import { assertNotOwnAgent } from './loop-limit-guard'
import type { LoopNestedWork } from './loop-nested-work'
import type { LoopStore } from './loop-store'

const MS_PER_MINUTE = 60_000

function fail(code: LoopErrorCode, message: string): never {
  throw new LoopStoreError(code, message)
}

function toWhole(amount: number | undefined, scale: number): number | null {
  if (amount === undefined) {
    return null
  }
  const whole = Math.round(amount * scale)
  return Number.isSafeInteger(whole)
    ? whole
    : fail('loop_invalid_transition', 'That amount is too large')
}

const NOT_ACCEPTED = {
  'not-uncertain': 'That usage was already measured or accepted. Showing the current state.',
  'cost-required': 'This loop has a cost cap. Enter what that work cost.',
  'time-required':
    'This loop has a time cap. Enter how long that work took; if the limit is required, at least the time it was allowed.'
} as const

/** What a person can see and settle about an adaptive loop's budget and attempts. */
export function createLoopBudgetOperations(deps: {
  service: { get(loopId: string): LoopSnapshot | null; refresh(loopId: string): LoopSnapshot }
  store: Pick<LoopStore, 'getLoop'>
  ledger: LoopBudgetLedger
  attempts: LoopAttemptRecorder
  readSession: LoopSessionReader
  runtime: LoopDriverRuntime
  nestedWork?: Pick<LoopNestedWork, 'refresh' | 'report'>
  /** The panes of a loop's race workers, which are its own agents too. */
  raceWorkersOf?(loopId: string): readonly LoopAgentPane[]
}): Pick<AdaptiveLoopOperations, 'budget' | 'acceptUnmeasured' | 'attempts'> {
  const { service, ledger, attempts, runtime } = deps
  const adaptiveLoop = (loopId: string): StoredLoop =>
    requireAdaptiveLoop(deps, loopId, 'Only an adaptive loop keeps a budget and attempts')
  return {
    budget: async (loopId) => {
      await deps.nestedWork?.refresh(adaptiveLoop(loopId).id, { readsAll: true })
      if (await ledger.readLateUsage(adaptiveLoop(loopId), deps.readSession)) {
        service.refresh(loopId)
      }
      const loop = adaptiveLoop(loopId)
      const report = loopBudgetReport(loop, ledger.read(loop), ledger.events(loopId))
      return deps.nestedWork ? { ...report, nestedWork: deps.nestedWork.report(loopId) } : report
    },

    acceptUnmeasured: async (params, caller) => {
      const loop = adaptiveLoop(params.loopId)
      const raceWorkers = deps.raceWorkersOf?.(params.loopId)
      assertNotOwnAgent({ loop, caller, raceWorkers, runtime })
      if (caller.kind === 'avatar') {
        fail('loop_limit_refused', 'Only a person can accept unmeasured usage')
      }
      const accepted = ledger.acceptUnmeasured(params.loopId, {
        opId: params.operationId,
        assumedMicros: toWhole(params.assumedCostUsd, MICROS_PER_DOLLAR),
        assumedActiveMs: toWhole(params.assumedActiveMinutes, MS_PER_MINUTE),
        by: caller.kind
      })
      if (accepted !== 'accepted') {
        fail('loop_invalid_transition', NOT_ACCEPTED[accepted])
      }
      return service.refresh(params.loopId)
    },

    attempts: async (loopId, limit) => attempts.report(adaptiveLoop(loopId), limit)
  }
}
