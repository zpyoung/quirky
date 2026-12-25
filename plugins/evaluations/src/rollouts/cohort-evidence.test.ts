import { describe, expect, it } from 'vitest'
import { cohortEvidence, liveEffects } from './cohort-evidence'
import {
  CANDIDATE,
  deployment,
  evidence,
  FOLLOW_UP,
  GRACE,
  outcomeOf,
  PRIOR,
  sha,
  START
} from './deployment-fixtures'
import { outcomeProblems, type LiveOutcome, type RecordedOutcome } from './live-outcome'
import type { Assignment } from './run-assignment'

const assignment = (
  runId: string,
  arm: 'candidate' | 'baseline',
  change: Partial<Assignment> = {}
): Assignment => ({
  version: 1,
  runId,
  taskId: runId,
  deploymentId: deployment.id,
  arm,
  configuration: arm === 'candidate' ? CANDIDATE : PRIOR,
  assignedAt: START,
  reasons: [],
  ...change
})
const recorded = (outcome: LiveOutcome): RecordedOutcome => ({
  outcome,
  recordedAt: outcome.observedAt,
  isLate: false
})
const DONE = START + FOLLOW_UP
const read = (assignments: Assignment[], outcomes: LiveOutcome[], now = DONE) =>
  cohortEvidence({ deployment, assignments, outcomes: outcomes.map(recorded), now }).candidate
const one = (change: Partial<LiveOutcome>, now?: number) =>
  read([assignment('r', 'candidate')], [outcomeOf('r', DONE, change)], now)

describe('one run', () => {
  it('counts a pass only from complete, independent, live evidence after the follow-up', () => {
    const passes = (change: Partial<LiveOutcome>) => one(change).constraints[0]?.passed
    expect(passes({})).toBe(1)
    expect(passes({ observedAt: DONE - 1 })).toBe(0)
    expect(passes({ status: 'pending' })).toBe(0)
    for (const change of [
      { origin: 'worker-claim' },
      { nature: 'simulated' },
      { partition: 'holdout' },
      { quality: 'partial' },
      { observedAt: START - 1 }
    ] as const) {
      expect(passes({ evidence: [evidence(change)] })).toBe(0)
    }
  })

  it('counts a confirmed failure at once, even from truncated evidence, but not a bare claim', () => {
    const failures = (from: Parameters<typeof evidence>[0]) =>
      one({
        status: 'pending',
        observedAt: START,
        constraints: [{ id: 'permissions', status: 'failed' }],
        evidence: [evidence(from)]
      }).failures
    expect(failures({ quality: 'partial' })).toEqual([
      { constraintId: 'permissions', runId: 'r', evidenceIds: ['ci-report'] }
    ])
    expect(failures({ origin: 'worker-claim' })).toEqual([])
  })

  it('keeps an unknown value unknown and a partial cost open at the top', () => {
    const units = (measurements: LiveOutcome['measurements']) => one({ measurements }).units
    expect(units({})).toEqual({
      correct: [{ low: null, high: null }],
      cost: [{ low: null, high: null }]
    })
    expect(units({ cost: { value: 40, quality: 'partial' } }).cost).toEqual([
      { low: 40, high: null }
    ])
    expect(units({ correct: { value: 7, quality: 'reported' } }).correct).toEqual([
      { low: null, high: null }
    ])
    expect(units({ cost: { value: -40, quality: 'reported' } }).cost).toEqual([
      { low: null, high: null }
    ])
  })

  it('reports an overdue outcome, a gap and another provider', () => {
    const pending = read([assignment('r', 'candidate')], [], DONE + GRACE - 1)
    expect(pending).toMatchObject({ outstandingRunIds: ['r'], missingRunIds: [] })
    const overdue = read([assignment('r', 'candidate')], [], DONE + GRACE)
    expect(overdue).toMatchObject({ outstandingRunIds: [], missingRunIds: ['r'] })
    expect(one({ constraints: [] }).missingRunIds).toEqual(['r'])
    expect(one({ providers: null })).toMatchObject({ missingRunIds: ['r'], driftedRunIds: [] })
    expect(one({ providers: sha('9') }).driftedRunIds).toEqual(['r'])
  })
})

it('treats retries as one task: first quality, summed cost, and any failure', () => {
  const both = [
    assignment('first', 'candidate', { taskId: 'task' }),
    assignment('second', 'candidate', { taskId: 'task', assignedAt: START + 1 })
  ]
  const failed = outcomeOf('first', DONE, {
    measurements: {
      correct: { value: 0, quality: 'reported' },
      cost: { value: 30, quality: 'reported' }
    },
    constraints: [{ id: 'permissions', status: 'failed' }]
  })
  const passed = { evidence: [evidence({ observedAt: DONE })] }
  const arm = read(both, [failed, outcomeOf('second', DONE + 1, passed)], DONE + 1)
  expect(arm).toMatchObject({
    tasks: 1,
    settledTasks: 1,
    units: { correct: [{ low: 0, high: 0 }], cost: [{ low: 130, high: 130 }] },
    constraints: [{ passed: 0, failed: 1, unknown: 0 }],
    retries: { tasks: 1, runIds: ['second'] }
  })
  expect(read(both, [failed]).units).toEqual({
    correct: [{ low: 0, high: 0 }],
    cost: [{ low: null, high: null }]
  })
})

it('does not let a good retry stand in for a first run that nobody reported', () => {
  const both = [
    assignment('second', 'candidate', { taskId: 'task', assignedAt: START + 1 }),
    assignment('first', 'candidate', { taskId: 'task' })
  ]
  const passed = { evidence: [evidence({ observedAt: DONE })] }
  const arm = read(both, [outcomeOf('second', DONE + 1, passed)], DONE + GRACE)
  expect(arm).toMatchObject({
    units: { correct: [{ low: null, high: null }] },
    missingRunIds: ['first'],
    retries: { tasks: 1, runIds: ['second'] }
  })
})

it('widens an effect for missing outcomes, so leaving out bad runs can not help', () => {
  const ids = Array.from({ length: 60 }, (_, index) => `r${index}`)
  const assignments = (['candidate', 'baseline'] as const).flatMap((arm) =>
    ids.map((id) => assignment(`${arm}-${id}`, arm))
  )
  const relation = (reported: number) => {
    const outcomes = assignments
      .filter(({ arm }, index) => arm === 'baseline' || index < reported)
      .map(({ runId }) => outcomeOf(runId, DONE))
    const effects = liveEffects(
      deployment,
      cohortEvidence({ deployment, assignments, outcomes: outcomes.map(recorded), now: DONE })
    )
    return effects.correct?.effect.noWorse
  }
  expect(relation(60)).toBe(true)
  expect(relation(40)).toBe(false)
})

describe('recording an outcome', () => {
  const first = outcomeOf('r', DONE)
  const codes = (outcome: LiveOutcome, known: LiveOutcome[] = []) =>
    outcomeProblems({
      outcome,
      assignedAt: START,
      metricIds: ['correct', 'cost'],
      constraintIds: ['permissions'],
      recorded: known.map(recorded),
      now: DONE
    }).map(({ code }) => code)

  it('corrects a final outcome only by naming it, and replaces a pending one freely', () => {
    const second = { ...first, outcomeId: 'second' }
    expect(codes(second, [first])).toEqual(['outcome_needs_supersedes'])
    expect(codes({ ...second, supersedes: first.outcomeId }, [first])).toEqual([])
    expect(codes({ ...second, supersedes: 'other' }, [first])).toEqual(['supersedes_other_outcome'])
    expect(codes(second, [{ ...first, status: 'pending' }])).toEqual([])
  })

  it('refuses impossible times and undeclared names', () => {
    expect(codes({ ...first, observedAt: DONE + 1 })).toEqual(['outcome_from_future'])
    expect(codes({ ...first, observedAt: START - 1 })).toEqual(['outcome_before_assignment'])
    const older = { ...first, outcomeId: 'older', observedAt: DONE - 1 }
    expect(codes(older, [{ ...first, status: 'pending' }])).toEqual(['outcome_stale'])
    expect(
      codes({
        ...first,
        measurements: { speed: { value: 1, quality: 'reported' } },
        constraints: [{ id: 'constructor', status: 'passed' }]
      })
    ).toEqual(['metric_undeclared', 'constraint_undeclared'])
  })
})
