import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import type { LoopBudgetSummary } from '../../shared/fork-loops/loop-budget-report'
import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type { IterationSettlement } from './iteration-observer'
import { loopBudgetSummary } from './loop-budget-accounting'
import type { Harness } from './loop-driver.test-support'

export const TESTS_PASS: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'complete',
    signals: [
      {
        id: 'tests',
        label: 'Unit tests',
        required: true,
        runWhen: 'every-iteration',
        probe: { kind: 'command', command: 'pnpm test', timeoutSeconds: 60 }
      }
    ]
  }
}

export function adaptiveLoop(rest: Partial<LoopConfig> = {}): Partial<LoopConfig> {
  return { done: {}, sessionPolicy: 'continue', adaptive: TESTS_PASS, ...rest }
}

/** Scripts agent turns that take time and money, each session keeping its own running total. */
export function scriptTurns(
  h: Harness,
  turns: { ms?: number; costUsd?: number; ending?: IterationSettlement }[]
): void {
  const totals = new Map<string, number>()
  const session = (): string => `session-${h.state.launches}`
  h.tools.readUsage.mockImplementation(async () => ({
    providerSessionId: session(),
    costUsd: totals.get(session()) ?? 0,
    totalTokens: 0
  }))
  for (const { ms = 0, costUsd = 0, ending } of turns) {
    h.steps.push(() => {
      h.state.clock += ms
      totals.set(session(), (totals.get(session()) ?? 0) + costUsd)
      return ending ?? { kind: 'settled', settledAt: h.state.clock }
    })
  }
}

export function budgetOf(h: Harness): LoopBudgetSummary {
  const loop = h.row()
  return loopBudgetSummary(loop, h.ledger.read(loop))
}

export function countRows(h: Harness, table: string): unknown {
  return h.database.connection().prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()
}
