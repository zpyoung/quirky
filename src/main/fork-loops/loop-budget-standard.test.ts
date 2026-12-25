import { afterEach, expect, it } from 'vitest'
import { countRows, scriptTurns } from './loop-budget.test-support'
import { closeHarnessDatabases, createHarness, FAIL } from './loop-driver.test-support'

afterEach(closeHarnessDatabases)

it.each([
  ['a cap', { maxCostUsd: 1 }, 'git'],
  ['a crash and a cap', { maxIterations: 2 }, 'folder']
] as const)(
  'runs a Standard loop the same with and without a ledger: %s',
  async (name, caps, workspace) => {
    const run = async (paid: boolean) => {
      const h = createHarness({ paid, workspace, config: { caps }, checks: Array(4).fill(FAIL) })
      scriptTurns(h, [
        ...(name === 'a cap'
          ? []
          : [{ costUsd: 0.1, ending: { kind: 'crashed', exitCode: 1 } as const }]),
        ...Array.from({ length: 3 }, () => ({ ms: 5000, costUsd: 0.6 }))
      ])
      await h.run()
      return h
    }
    const before = await run(false)
    const after = await run(true)

    expect(after.row()).toEqual(before.row())
    expect(after.row().state).toBe('paused')
    expect(after.changes).toEqual(before.changes)
    expect(after.prompts).toEqual(before.prompts)
    expect(after.store.listIterations('loop-1')).toEqual(before.store.listIterations('loop-1'))
    for (const table of [
      'loop_budget_allowances',
      'loop_budget_operations',
      'loop_budget_events',
      'loop_attempts'
    ]) {
      expect(countRows(after, table), table).toEqual({ count: 0 })
    }
  }
)
