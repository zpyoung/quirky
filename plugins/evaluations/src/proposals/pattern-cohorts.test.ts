import { describe, expect, it } from 'vitest'
import { analyzePattern } from './pattern-cohorts'
import {
  AS_OF,
  COHORT,
  digest,
  failed,
  groupsOf,
  harmfulRuns,
  observation,
  PARENT,
  PARENT_DIGEST,
  repeated,
  signal,
  snapshotOf,
  STALE_COMPLETION,
  WINDOW
} from './proposal-fixtures'
import type { RunObservation } from './run-observation'

const present = { signals: [signal('present')] }
const only = (observations: RunObservation[]) => {
  const groups = groupsOf(observations)
  expect(groups).toHaveLength(1)
  return groups[0]
}

it('counts one task and every exposure when a task is tried again and again', () => {
  const attempt = (number: number, changes: Partial<RunObservation> = {}): RunObservation =>
    observation(`a${number}`, {
      taskId: 'task',
      familyId: 'family',
      attempt: number,
      outcome: failed,
      ...present,
      ...changes
    })
  const group = only([
    attempt(3, { outcome: { status: 'succeeded', observedAt: 1_200 } }),
    attempt(1),
    attempt(2),
    observation('other')
  ])
  expect(group).toMatchObject({
    tasks: { present: 1, absent: 1, unknown: 0 },
    exposures: { present: 3, absent: 1, unknown: 0 },
    outcomes: { present: { succeeded: 1, failed: 0, unknown: 0 } },
    supportingRunIds: [],
    contraryRunIds: ['run-a1', 'run-a2', 'run-a3']
  })
})

it('keeps failed and pending recoveries next to the successful ones', () => {
  const group = only([
    ...repeated(3, 'recovered', () => present),
    ...repeated(2, 'lost', () => ({ ...present, outcome: failed })),
    ...repeated(4, 'pending', () => ({
      ...present,
      endedAt: null,
      outcome: { status: 'pending', observedAt: null }
    })),
    ...repeated(1, 'clean', () => ({ outcome: failed }))
  ])
  expect(group?.outcomes.present).toEqual({ succeeded: 3, failed: 2, unknown: 4 })
  expect(group?.coverage).toBeCloseTo(0.6)
  expect(group?.supportingRunIds).toEqual(['run-lost-0', 'run-lost-1'])
  expect(group?.contraryRunIds).toContain('run-clean-0')
})

it('ignores a signal that came after the outcome or has no time', () => {
  const group = only([
    observation('late', { signals: [signal('present', { actionableAt: 1_201 })] }),
    observation('undated', { signals: [signal('present', { actionableAt: null })] }),
    observation('in-time', present)
  ])
  expect(group?.tasks).toEqual({ present: 1, absent: 0, unknown: 2 })
  expect(group?.droppedSignals).toEqual({ later_event: 1, undated_signal: 1 })
})

it('treats a missing signal, another version and a truncated trace as unknown, not as absent', () => {
  const group = only([
    observation('none', { signals: [] }),
    observation('old', {
      signals: [signal('absent', { pattern: { ...STALE_COMPLETION, version: 2 } })]
    }),
    observation('truncated', { coverage: 'partial' }),
    observation('truncated-but-seen', { ...present, coverage: 'partial' })
  ])
  expect(group?.tasks).toEqual({ present: 1, absent: 0, unknown: 3 })
})

it('measures cost from the first actionable signal, over later attempts on any model', () => {
  const tasks = Array.from({ length: 8 }, (_, index) => {
    const task = { taskId: `task-${index}`, familyId: `family-${index}` }
    return [
      observation(`first-${index}`, { ...task, ...present, outcome: failed }),
      observation(`second-${index}`, { ...task, attempt: 2, model: 'model-b' })
    ]
  })
  const byModel = (observations: RunObservation[]) =>
    groupsOf(observations, { groupBy: ['model'] }).find(({ key }) => key.model === 'model-a')
  const complete = byModel(tasks.flat())
  expect(complete?.afterSignal).toMatchObject({
    costMicros: { estimate: 1_400 },
    timeMs: { estimate: 140 },
    unmeasured: 0
  })
  const partial = byModel(
    tasks
      .flat()
      .map((entry) =>
        entry.runId === 'run-second-0'
          ? { ...entry, cost: { micros: 5, quality: 'partial' } }
          : entry
      )
  )
  expect(partial?.afterSignal).toMatchObject({ costMicros: { high: null }, unmeasured: 1 })
  const running = byModel(
    tasks
      .flat()
      .map((entry) => (entry.runId === 'run-second-0' ? { ...entry, endedAt: null } : entry))
  )
  expect(running?.afterSignal).toMatchObject({ timeMs: { high: null }, unmeasured: 1 })
})

it('groups separately and sets aside runs whose group is not recorded', () => {
  const report = analyzePattern({
    snapshot: snapshotOf([
      observation('a'),
      observation('b', { model: 'model-b' }),
      observation('c', { model: null }),
      observation('d', { cohort: { ...COHORT, projectKey: 'folder' } })
    ]),
    pattern: STALE_COMPLETION,
    window: WINDOW,
    groupBy: ['model']
  })
  expect(report.groups.map(({ key }) => key)).toEqual([
    { project: 'folder', model: 'model-a' },
    { project: 'project', model: 'model-a' },
    { project: 'project', model: 'model-b' }
  ])
  expect(report.ungrouped).toEqual({ runs: 1, tasks: 1 })
})

it('reports the same whatever a holdout run says', () => {
  const report = (sealed: Partial<RunObservation>[]) => {
    const { evidence } = observation('any')
    const hidden = sealed.map((changes, index) =>
      observation(`sealed-${index}`, {
        ...changes,
        evidence: { ...evidence, partition: 'holdout' }
      })
    )
    return analyzePattern({
      snapshot: snapshotOf([...harmfulRuns(), ...hidden]),
      pattern: STALE_COMPLETION,
      window: WINDOW,
      groupBy: ['taskClass']
    })
  }
  expect(report([{ ...present, outcome: failed }, {}])).toEqual(report([]))
})

it('compares two responses to one pattern, using the first response of each task', () => {
  const responded = (id: string, intervention: string | null, changes = {}): RunObservation =>
    observation(id, { signals: [signal('present', { intervention })], ...changes })
  const [group] = groupsOf(
    [
      responded('reset', 'reset'),
      responded('retry', 'retry', { taskId: 'both', familyId: 'both' }),
      responded('retry-then-reset', 'reset', { taskId: 'both', familyId: 'both', attempt: 2 }),
      responded('unrecorded', null),
      responded('research', 'research'),
      observation('never-met')
    ],
    { contrast: { kind: 'intervention', taken: 'reset', instead: 'retry' } }
  )
  expect(group).toMatchObject({ tasks: { present: 1, absent: 1, unknown: 1 }, outside: 2 })
  expect(group?.evidenceIds).not.toContain('evidence-never-met')
})

describe('a task that was only partly read', () => {
  const task = { taskId: 'task', familyId: 'family' }
  const first = observation('first', { ...task, ...present, outcome: failed })
  const second = observation('second', { ...task, attempt: 2 })
  const { evidence } = second

  it.each<[string, RunObservation[]]>([
    ['contradictory records', [second, { ...second, outcome: failed }]],
    [
      'only the word of a worker',
      [{ ...second, evidence: { ...evidence, origin: 'worker-claim' } }]
    ],
    ['facts from after the snapshot', [{ ...second, endedAt: AS_OF + 1 }]]
  ])('has an unknown outcome when its last attempt has %s', (_name, last) => {
    const group = only([first, ...last])
    expect(group?.outcomes.present).toEqual({ succeeded: 0, failed: 0, unknown: 1 })
    expect(group?.supportingRunIds).toEqual([])
    expect(group?.afterSignal.unmeasured).toBe(1)
  })

  it('is not free of the pattern when an earlier attempt is missing', () => {
    expect(only([second])?.tasks).toEqual({ present: 0, absent: 0, unknown: 1 })
  })

  it('stays in the denominators when none of its records can be trusted', () => {
    const contradictory = [first, { ...first, outcome: second.outcome }]
    expect(only([...contradictory, observation('other')])).toMatchObject({
      tasks: { present: 0, absent: 1, unknown: 1 },
      coverage: 0.5
    })
  })

  it('ignores a claim about an attempt that was also measured', () => {
    const claim = observation('claim', {
      ...task,
      runId: 'run-first',
      evidence: { ...evidence, origin: 'worker-claim' }
    })
    expect(only([first, claim])?.outcomes.present.failed).toBe(1)
  })
})

it('follows a task across models and past the window, and counts it once', () => {
  const task = { taskId: 'task', familyId: 'family' }
  const runs = [
    observation('first', { ...task, ...present, outcome: failed }),
    observation('second', {
      ...task,
      attempt: 2,
      model: 'model-b',
      startedAt: WINDOW.to,
      endedAt: 6_000,
      outcome: { status: 'succeeded', observedAt: 6_000 }
    })
  ]
  const [group, ...others] = groupsOf(runs, { groupBy: ['model'] })
  expect(others).toEqual([])
  expect(group).toMatchObject({
    key: { model: 'model-a' },
    tasks: { present: 1, absent: 0, unknown: 0 },
    outcomes: { present: { succeeded: 1, failed: 0 } }
  })
  expect(groupsOf(runs, { window: { from: WINDOW.to, to: AS_OF } })).toEqual([])
})

it('does not credit one revision with what a task did on another', () => {
  const task = { taskId: 'task', familyId: 'family' }
  const revised = {
    ...PARENT.configuration,
    definition: { id: 'feature', revision: 2, digest: digest('8') }
  }
  const group = only([
    observation('first', { ...task, ...present, outcome: failed }),
    observation('second', { ...task, attempt: 2, inputRevision: revised, outcome: failed }),
    observation('other')
  ])
  expect(group).toMatchObject({
    inputRevision: PARENT_DIGEST,
    tasks: { present: 0, absent: 1, unknown: 1 }
  })
})
