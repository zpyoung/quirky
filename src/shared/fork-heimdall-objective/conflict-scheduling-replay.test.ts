import { describe, expect, it } from 'vitest'
import type { AttemptEntry } from '../fork-heimdall/ledger-types'
import type { ObjectiveConflictSchedulingMode } from './conflict-scheduling-types'
import { decideObjective } from './decision'
import { attempt, ledger, node, projection, snapshot } from './decision-test-harness'

/** Assumed cost of one merge-train conflict: resume, resolve and re-validate. */
const REPAIR_MINUTES = 15

type ReplayTask = {
  key: string
  deps?: string[]
  minutes: number
  declaredPaths?: string[]
  territory?: string[]
  /** What the worker really changes, which the scheduler cannot see in advance. */
  changes: string[]
}
type ReplayFixture = { slots: number; tasks: ReplayTask[] }
type Run = {
  task: ReplayTask
  entry: AttemptEntry
  finishesAt: number
  baseApplyCount: number
}

const REGISTRY = 'src/registry.ts'

const FIXTURES: Record<string, ReplayFixture> = {
  'shared file, independent work ready': {
    slots: 2,
    tasks: [
      { key: 'a', minutes: 30, declaredPaths: [REGISTRY], changes: [REGISTRY] },
      { key: 'b', minutes: 30, declaredPaths: [REGISTRY], changes: [REGISTRY] },
      { key: 'c', minutes: 30, declaredPaths: ['src/c.ts'], changes: ['src/c.ts'] },
      { key: 'd', minutes: 30, declaredPaths: ['src/d.ts'], changes: ['src/d.ts'] }
    ]
  },
  'shared file, nothing else ready': {
    slots: 2,
    tasks: [
      { key: 'a', minutes: 30, declaredPaths: [REGISTRY], changes: [REGISTRY] },
      { key: 'b', minutes: 30, declaredPaths: [REGISTRY], changes: [REGISTRY] }
    ]
  },
  'shared file on two chains': {
    slots: 3,
    tasks: [
      { key: 'a', minutes: 20, declaredPaths: [REGISTRY, 'src/a.ts'], changes: [REGISTRY] },
      { key: 'a-ui', deps: ['a'], minutes: 25, declaredPaths: ['ui/a.ts'], changes: ['ui/a.ts'] },
      { key: 'b', minutes: 20, declaredPaths: [REGISTRY, 'src/b.ts'], changes: [REGISTRY] },
      { key: 'b-ui', deps: ['b'], minutes: 25, declaredPaths: ['ui/b.ts'], changes: ['ui/b.ts'] },
      { key: 'c', minutes: 20, declaredPaths: ['src/c.ts'], changes: ['src/c.ts'] },
      { key: 'd', minutes: 20, declaredPaths: ['src/d.ts'], changes: ['src/d.ts'] }
    ]
  },
  'broad globs, no real overlap': {
    slots: 2,
    tasks: [
      { key: 'a', minutes: 30, territory: ['src/**'], changes: ['src/a.ts'] },
      { key: 'b', minutes: 30, territory: ['src/**'], changes: ['src/b.ts'] },
      { key: 'c', minutes: 30, territory: ['docs/**'], changes: ['docs/c.md'] },
      { key: 'd', minutes: 30, territory: ['src/**'], changes: ['src/d.ts'] }
    ]
  },
  'wrong prediction': {
    slots: 2,
    tasks: [
      { key: 'a', minutes: 30, declaredPaths: [REGISTRY], changes: ['src/a.ts'] },
      { key: 'b', minutes: 30, declaredPaths: [REGISTRY], changes: ['src/b.ts'] }
    ]
  },
  'no metadata': {
    slots: 2,
    tasks: [
      { key: 'a', minutes: 30, changes: [REGISTRY] },
      { key: 'b', minutes: 30, changes: [REGISTRY] },
      { key: 'c', minutes: 30, changes: ['src/c.ts'] }
    ]
  }
}

/** Drives the real decision function on a virtual clock; only worker time and merges are modelled. */
function replay({ slots, tasks }: ReplayFixture, mode: ObjectiveConflictSchedulingMode) {
  const applied: ReplayTask[] = []
  const settled: AttemptEntry[] = []
  const order: string[] = []
  let active: Run[] = []
  let now = 0
  let conflicts = 0
  let holds = 0

  const fillSlots = (): void => {
    for (;;) {
      const world = snapshot(
        projection({
          nodes: tasks.map((task) =>
            node(
              task.key,
              applied.includes(task)
                ? {
                    deps: task.deps ?? [],
                    state: 'succeeded',
                    orchestrationTaskId: `task-${task.key}`
                  }
                : { deps: task.deps ?? [] }
            )
          )
        }),
        {
          budget: { wallClockActiveMs: 1, turns: 1_000 },
          parallel: { effectiveMaxConcurrency: slots, runningCount: 0, dispatches: [] },
          conflictScheduling: {
            mode,
            problem: null,
            tasks: tasks.map(({ key, declaredPaths, territory }) => ({
              taskKey: key,
              declaredPaths,
              territory
            })),
            records: []
          }
        }
      )
      const { action } = decideObjective(
        world,
        ledger([...settled, ...active.map((run) => run.entry)]),
        false,
        (schedule) => {
          holds += schedule.constraints.filter(({ strength }) => strength === 'hold').length
        }
      )
      if (action?.kind !== 'dispatch-node') {
        return
      }
      const task = tasks.find((candidate) => candidate.key === action.taskKey)
      if (!task) {
        throw new Error(`Dispatched an unknown task: ${action.taskKey}`)
      }
      order.push(`${now}:${task.key}`)
      active.push({
        task,
        entry: attempt(action, { dispatchId: `dispatch-${task.key}` }),
        finishesAt: now + task.minutes,
        baseApplyCount: applied.length
      })
    }
  }

  while (applied.length < tasks.length) {
    fillSlots()
    const next = active.toSorted((left, right) => left.finishesAt - right.finishesAt)[0]
    if (!next) {
      throw new Error('Replay stalled with work remaining')
    }
    now = next.finishesAt
    const collides = applied
      .slice(next.baseApplyCount)
      .some((other) => other.changes.some((path) => next.task.changes.includes(path)))
    if (collides) {
      conflicts += 1
      next.baseApplyCount = applied.length
      next.finishesAt += REPAIR_MINUTES
      continue
    }
    active = active.filter((run) => run !== next)
    settled.push({ ...next.entry, state: 'settled', effect: 'landed' })
    applied.push(next.task)
  }
  return {
    order,
    predictedHolds: holds > 0,
    measured: {
      conflicts,
      repairMin: conflicts * REPAIR_MINUTES,
      endToEndMin: now,
      tasksPerHour: Math.round((tasks.length / now) * 600) / 10
    }
  }
}

describe('conflict scheduling replay', () => {
  it.each(Object.entries(FIXTURES))('shadow repeats the baseline exactly: %s', (_name, fixture) => {
    const off = replay(fixture, 'off')
    const shadow = replay(fixture, 'shadow')
    expect(shadow.order).toEqual(off.order)
    expect(shadow.measured).toEqual(off.measured)
    expect(off.predictedHolds).toBe(false)
  })

  // docs/reference/heimdall-watcher.md quotes these numbers
  it('measures the trade-off of enforcement', () => {
    const measured = Object.fromEntries(
      Object.entries(FIXTURES).map(([name, fixture]) => [
        name,
        { off: replay(fixture, 'off').measured, enforce: replay(fixture, 'enforce').measured }
      ])
    )
    expect(measured).toEqual({
      'shared file, independent work ready': {
        off: { conflicts: 1, repairMin: 15, endToEndMin: 75, tasksPerHour: 3.2 },
        enforce: { conflicts: 0, repairMin: 0, endToEndMin: 60, tasksPerHour: 4 }
      },
      'shared file, nothing else ready': {
        off: { conflicts: 1, repairMin: 15, endToEndMin: 45, tasksPerHour: 2.7 },
        enforce: { conflicts: 0, repairMin: 0, endToEndMin: 60, tasksPerHour: 2 }
      },
      'shared file on two chains': {
        off: { conflicts: 1, repairMin: 15, endToEndMin: 60, tasksPerHour: 6 },
        enforce: { conflicts: 0, repairMin: 0, endToEndMin: 65, tasksPerHour: 5.5 }
      },
      'broad globs, no real overlap': {
        off: { conflicts: 0, repairMin: 0, endToEndMin: 60, tasksPerHour: 4 },
        enforce: { conflicts: 0, repairMin: 0, endToEndMin: 60, tasksPerHour: 4 }
      },
      'wrong prediction': {
        off: { conflicts: 0, repairMin: 0, endToEndMin: 30, tasksPerHour: 4 },
        enforce: { conflicts: 0, repairMin: 0, endToEndMin: 60, tasksPerHour: 2 }
      },
      'no metadata': {
        off: { conflicts: 1, repairMin: 15, endToEndMin: 60, tasksPerHour: 3 },
        enforce: { conflicts: 1, repairMin: 15, endToEndMin: 60, tasksPerHour: 3 }
      }
    })
  })
})
