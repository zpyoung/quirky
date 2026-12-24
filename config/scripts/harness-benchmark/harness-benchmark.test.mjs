import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { defaultArms, parseArm } from './arms/arm-registry.mjs'
import { openCostLedger, planAttempts, runHarnessBenchmark } from './harness-benchmark.mjs'
import { buildReport } from './run-report.mjs'

const OPTIONS = { runId: 'test-run', seed: 1, repetitions: 2 }
const reasonsOf = ({ records }, armId) => [
  ...new Set(records.filter((record) => record.armId === armId).map(({ reason }) => reason))
]

describe('live arms', () => {
  it('are unavailable until somebody allows them', async () => {
    const result = await runHarnessBenchmark({ ...OPTIONS, arms: defaultArms({ standin: false }) })
    expect(result.run.live).toBe(false)
    expect(result.records).toHaveLength(3 * 5 * 2)
    for (const { armId } of result.arms) {
      expect(reasonsOf(result, armId)).toEqual(['live-disabled'])
    }
  })

  it('need a cost ceiling', async () => {
    await expect(
      runHarnessBenchmark({ ...OPTIONS, arms: defaultArms({ standin: false }), live: true })
    ).rejects.toThrow('cost ceiling')
  })

  it('stay unavailable without a program or an adapter, and keep every attempt planned', async () => {
    const missing = path.join(import.meta.dirname, 'no-such-program')
    const result = await runHarnessBenchmark({
      ...OPTIONS,
      arms: ['stock=pi-bolt:some-model@high', 'durable=pi-durable', 'other=codex'].map(parseArm),
      live: true,
      maxCostUsd: 1,
      binaries: { 'pi-bolt': missing }
    })
    expect(reasonsOf(result, 'stock')).toEqual(['binary-missing'])
    expect(reasonsOf(result, 'durable')).toEqual(['adapter-missing'])
    expect(reasonsOf(result, 'other')).toEqual(['model-not-chosen'])
    expect(buildReport(result).arms.map(({ planned, scored }) => [planned, scored])).toEqual([
      [10, 0],
      [10, 0],
      [10, 0]
    ])
  })
})

describe('the plan', () => {
  const plan = (seed) =>
    planAttempts({
      tasks: ['first', 'second', 'third'].map((taskId) => ({ taskId })),
      arms: ['stock', 'other'].map((armId) => ({ exported: { armId } })),
      repetitions: 4,
      seed
    }).map(({ repetition, task, arm }) => [repetition, task.taskId, arm.exported.armId])

  it('repeats for a seed and changes with it', () => {
    expect(plan(1)).toEqual(plan(1))
    expect(plan(1)).not.toEqual(plan(2))
  })

  it('finishes a repetition of every arm and task before the next one', () => {
    const planned = plan(1)
    for (let repetition = 1; repetition <= 4; repetition += 1) {
      const block = planned.slice((repetition - 1) * 6, repetition * 6)
      expect(new Set(block.map(([, ...pair]) => pair.join())).size).toBe(6)
      expect(new Set(block.map(([number]) => number))).toEqual(new Set([repetition]))
    }
  })
})

it('charges the whole budget for an attempt whose cost is not known', () => {
  const ledger = openCostLedger(2)
  ledger.settle({ micros: '250000', quality: 'reported' }, 1)
  expect(ledger.canAfford(1)).toBe(true)
  ledger.settle({ micros: '10', quality: 'partial' }, 1)
  expect(ledger.canAfford(1)).toBe(false)
  expect(ledger.canAfford(0.75)).toBe(true)
})
