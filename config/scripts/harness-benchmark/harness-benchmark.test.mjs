import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { defaultArms, parseArm } from './arms/arm-registry.mjs'
import { openCostLedger, planAttempts, runHarnessBenchmark } from './harness-benchmark.mjs'
import { readRunRecordsExport } from './run-records-v1.ts'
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
    // An arm with no adapter has shown nothing, so it is never live evidence.
    expect(result.arms.find(({ armId }) => armId === 'durable').configuration.evidence).toBe(
      'synthetic'
    )
    expect(buildReport(result).arms.map(({ planned, scored }) => [planned, scored])).toEqual([
      [10, 0],
      [10, 0],
      [10, 0]
    ])
  })
})

describe('a run that cannot be recorded', () => {
  const arms = defaultArms({ standin: false })
  it.each([
    ['a run id with a space', { runId: 'baseline 1' }, 'run.runId'],
    ['two arms with one configuration', { arms: ['a=codex', 'b=codex'].map(parseArm) }, 'share'],
    ['two arms with one id', { arms: ['a=codex', 'a=claude-code'].map(parseArm) }, 'share'],
    ['no repetitions', { repetitions: 0 }, 'run.repetitions']
  ])('is refused before its first attempt: %s', async (_name, changes, problem) => {
    const onAttempt = vi.fn()
    await expect(runHarnessBenchmark({ ...OPTIONS, arms, ...changes, onAttempt })).rejects.toThrow(
      problem
    )
    expect(onAttempt).not.toHaveBeenCalled()
  })
})

it('hands over a valid export of every planned attempt as each one ends', async () => {
  const planned = []
  await runHarnessBenchmark({
    ...OPTIONS,
    arms: [parseArm('durable=pi-durable')],
    onAttempt(_record, soFar) {
      expect(readRunRecordsExport(soFar).ok).toBe(true)
      planned.push(buildReport(soFar).arms[0].planned)
    }
  })
  expect(planned).toEqual(Array.from({ length: 10 }, () => 10))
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
