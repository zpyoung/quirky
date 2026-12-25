import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { LoopCallMeter, LoopCallRound, LoopCallUsage } from './loop-call-meter'

/** Pays for the calls of one measuring round, and settles each one even when it throws. */
export function createLoopCallMeter(
  ledger: Pick<LoopBudgetLedger, 'startCall' | 'finishCall'>,
  round: LoopCallRound,
  now: () => number
): LoopCallMeter {
  return {
    run: async (call, execute) => {
      const started = ledger.startCall(round, call)
      if (!started.ok) {
        return started
      }
      let usage: LoopCallUsage | null = null
      const startedAt = now()
      try {
        const value = await execute({
          maxCostUsd: started.maxCostUsd,
          report: (reported) => {
            usage = reported
          }
        })
        return { ok: true, value }
      } finally {
        ledger.finishCall(round, started.opId, { usage, elapsedMs: now() - startedAt })
      }
    }
  }
}
