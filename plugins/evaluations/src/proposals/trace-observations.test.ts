import { describe, expect, it } from 'vitest'
import {
  isTrajectoryUnknown,
  type TrajectoryBody,
  type TrajectoryEvent,
  type TrajectoryOrigin
} from '@quirky/plugin-sdk/trajectory'
import { findConfounders } from './confounders'
import { analyzePattern } from './pattern-cohorts'
import { assessPatternSupport } from './pattern-support'
import { SUPPORT_POLICY } from './proposal-fixtures'
import { snapshotDigest, type AnalysisSnapshot, type PatternRef } from './run-observation'
import {
  traceObservations,
  TRACE_ALTERNATING_FAILURES,
  TRACE_REPEATED_FAILURE,
  type TraceRunInput
} from './trace-observations'

const BASE = Date.UTC(2026, 0, 1, 10, 0, 0)
const AS_OF = BASE + 3_600_000
const WINDOW = { from: BASE, to: AS_OF }
const PROJECT = 'project-1'
const COHORT = { taskClass: 'concurrency', risk: 'high' }
const at = (seconds: number): string => new Date(BASE + seconds * 1000).toISOString()

function event(
  id: string,
  seconds: number,
  body: TrajectoryBody,
  patch: {
    run?: string
    attempt?: string
    project?: string
    basis?: 'observed' | 'imported' | 'inferred'
    coverage?: 'complete' | 'partial' | 'unknown'
  } = {}
): TrajectoryEvent {
  // SAFETY: envelope and body are disjoint by construction; only their intersection typechecks.
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'log-1', epoch: 'epoch-1', sequence: 1 },
    observedAt: at(seconds),
    scope: {
      project: patch.project ?? PROJECT,
      host: 'host-1',
      objectiveRevision: 'goal-1',
      session: 'session-1',
      run: patch.run ?? 'run-1',
      attempt: patch.attempt ?? 'attempt-1',
      branch: null,
      turn: null
    },
    actor: { kind: 'host', id: null },
    span: `span:${id}`,
    parentSpan: null,
    provenance: { producer: 'test', producerVersion: '1', basis: patch.basis ?? 'observed' },
    snapshot: null,
    coverage: { status: patch.coverage ?? 'complete', missing: [] },
    ...body
  } as unknown as TrajectoryEvent
}

const launch = (
  id: string,
  seconds: number,
  run: string,
  attempt: string,
  model: string,
  origin: TrajectoryOrigin = { kind: 'new' }
): TrajectoryEvent =>
  event(
    id,
    seconds,
    { type: 'launch', agent: 'pi-bolt', model: { provider: 'test', id: model }, origin },
    { run, attempt }
  )

const usage = (id: string, seconds: number, run: string, micros: number): TrajectoryEvent =>
  event(
    id,
    seconds,
    {
      type: 'usage',
      inference: id,
      model: { provider: 'test', id: 'model-a' },
      retryOf: null,
      charge: 'new',
      tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
      cost: { currency: 'USD', micros: String(micros), quality: 'reported' }
    },
    { run }
  )

const check = (
  id: string,
  seconds: number,
  run: string,
  name: string,
  status: 'passed' | 'failed',
  attempt = 'attempt-1',
  patch: { basis?: 'observed' | 'inferred'; coverage?: 'complete' | 'partial' } = {}
): TrajectoryEvent =>
  event(
    id,
    seconds,
    { type: 'check', check: name, status, evidence: [] },
    {
      run,
      attempt,
      basis: patch.basis,
      coverage: patch.coverage
    }
  )

function traceRun(run: string, failing: boolean, model = 'model-a'): TraceRunInput {
  const events = [
    launch(`${run}-launch`, 0, run, 'attempt-1', model),
    usage(`${run}-u1`, 10, run, 400),
    check(`${run}-c1`, 20, run, 'unit', 'failed'),
    check(`${run}-c2`, 30, run, 'unit', 'failed'),
    usage(`${run}-u2`, 40, run, 600),
    check(`${run}-c3`, 50, run, 'unit', failing ? 'failed' : 'passed')
  ]
  return {
    events,
    cohort: COHORT,
    familyId: `family-${run}`,
    component: 'runtime',
    complexity: 'medium',
    toolVersion: 'tool-1',
    harnessRevision: 'harness-1'
  }
}

function cleanRun(run: string, failing: boolean): TraceRunInput {
  return {
    events: [
      launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
      check(`${run}-c1`, 20, run, 'unit', 'passed'),
      ...(failing ? [check(`${run}-c2`, 30, run, 'unit', 'failed')] : [])
    ],
    cohort: COHORT,
    familyId: `family-${run}`,
    component: 'runtime',
    complexity: 'medium',
    toolVersion: 'tool-1',
    harnessRevision: 'harness-1'
  }
}

function alternatingRun(run: string): TraceRunInput {
  return {
    events: [
      launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
      check(`${run}-c1`, 10, run, 'unit', 'failed'),
      check(`${run}-c2`, 20, run, 'lint', 'failed'),
      check(`${run}-c3`, 30, run, 'unit', 'failed'),
      check(`${run}-c4`, 40, run, 'lint', 'failed'),
      check(`${run}-c5`, 50, run, 'unit', 'failed')
    ],
    cohort: COHORT,
    familyId: `family-${run}`,
    component: 'runtime',
    complexity: 'medium',
    toolVersion: 'tool-1',
    harnessRevision: 'harness-1'
  }
}

function snapshotOf(runs: readonly TraceRunInput[]): AnalysisSnapshot {
  return traceObservations(runs, { projectKey: PROJECT, asOf: AS_OF }).snapshot
}

function supportFor(
  snapshot: AnalysisSnapshot,
  pattern: PatternRef,
  contrast?: { kind: 'intervention'; taken: string; instead: string }
) {
  const { groups } = analyzePattern({
    snapshot,
    pattern,
    window: WINDOW,
    groupBy: [],
    ...(contrast ? { contrast } : {})
  })
  expect(groups).toHaveLength(1)
  const group = groups[0]
  if (group === undefined) {
    throw new Error('group_missing')
  }
  return {
    group,
    support: assessPatternSupport(group, findConfounders(group, 0.3), SUPPORT_POLICY)
  }
}

const codes = (support: ReturnType<typeof supportFor>['support']): string[] =>
  support.reasons.map(({ code }) => code)

describe('seeded trace patterns', () => {
  it('proposes only the rarer concentrated rework, with the benign retry as counterevidence', () => {
    const benign = [
      ...Array.from({ length: 60 }, (_, index) => traceRun(`retry-${index}`, index < 6)),
      ...Array.from({ length: 40 }, (_, index) => cleanRun(`direct-${index}`, index < 4))
    ]
    const repeated = supportFor(snapshotOf(benign), TRACE_REPEATED_FAILURE)
    expect(repeated.support).toMatchObject({
      status: 'observation',
      tasks: { present: 60, absent: 40 },
      outcomes: { present: { failed: 6, succeeded: 54 }, absent: { failed: 4, succeeded: 36 } }
    })
    expect(repeated.support.contraryRunIds).toHaveLength(58)
    expect(codes(repeated.support)).toEqual(['effect_uncertain'])

    const concentrated = [
      ...Array.from({ length: 12 }, (_, index) => alternatingRun(`missed-${index}`)),
      ...Array.from({ length: 40 }, (_, index) => cleanRun(`clean-${index}`, index < 2))
    ]
    const snapshot = snapshotOf(concentrated)
    const { group, support } = supportFor(snapshot, TRACE_ALTERNATING_FAILURES)
    expect(support).toMatchObject({
      status: 'supported',
      tasks: { present: 12, absent: 40 },
      outcomes: { present: { failed: 12 }, absent: { failed: 2, succeeded: 38 } }
    })
    expect(group.supportingRunIds).toHaveLength(12)
    expect(support.contraryRunIds).toHaveLength(2)
    expect(support.contraryRunIds.every((id) => id.includes(':clean-'))).toBe(true)
    // The common benign retry does not leak into the alternating cohort denominators.
    expect(group.tasks.present).toBe(12)
  })

  it('measures time and cost after the first actionable trace signal', () => {
    const [observation] = snapshotOf([traceRun('timed-1', false)]).observations
    const repeated = observation?.signals.find(
      ({ pattern }) => pattern.id === TRACE_REPEATED_FAILURE.id
    )
    expect(repeated).toMatchObject({
      presence: 'present',
      actionableAt: BASE + 30_000,
      costAfterMicros: 600,
      timeAfterMs: 20_000,
      intervention: 'retry'
    })
    expect(observation?.cost).toEqual({ micros: 1000, quality: 'reported' })
  })

  it('compares reset with retry as the first response to the same trace pattern', () => {
    const resetRun = (run: string): TraceRunInput => ({
      events: [
        launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
        check(`${run}-c1`, 10, run, 'unit', 'failed'),
        check(`${run}-c2`, 20, run, 'unit', 'failed'),
        launch(`${run}-launch-2`, 30, run, 'attempt-2', 'model-a', {
          kind: 'reset',
          parent: { host: 'host-1', session: 'session-1', run, attempt: 'attempt-1' },
          at: `${run}-c2`
        }),
        check(`${run}-c3`, 40, run, 'unit', 'passed', 'attempt-2')
      ],
      cohort: COHORT,
      familyId: `family-${run}`
    })
    const retryRun = (run: string): TraceRunInput => ({
      events: [
        launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
        check(`${run}-c1`, 10, run, 'unit', 'failed'),
        check(`${run}-c2`, 20, run, 'unit', 'failed'),
        check(`${run}-c3`, 30, run, 'unit', 'failed')
      ],
      cohort: COHORT,
      familyId: `family-${run}`
    })
    const { group } = supportFor(
      snapshotOf([
        ...Array.from({ length: 12 }, (_, index) => resetRun(`reset-${index}`)),
        ...Array.from({ length: 12 }, (_, index) => retryRun(`retry-${index}`))
      ]),
      TRACE_REPEATED_FAILURE,
      { kind: 'intervention', taken: 'reset', instead: 'retry' }
    )
    expect(group.tasks).toEqual({ present: 12, absent: 12, unknown: 0 })
    expect(group.outcomes.present).toMatchObject({ succeeded: 12, failed: 0 })
    expect(group.outcomes.absent).toMatchObject({ succeeded: 0, failed: 12 })
  })
})

describe('snapshot discipline', () => {
  const concentrated = (): TraceRunInput[] => [
    ...Array.from({ length: 12 }, (_, index) => alternatingRun(`missed-${index}`)),
    ...Array.from({ length: 40 }, (_, index) => cleanRun(`clean-${index}`, index < 2))
  ]

  it('repeats identically, drops support when a source is removed, and regroups on a new model', () => {
    const first = traceObservations(concentrated(), { projectKey: PROJECT, asOf: AS_OF })
    const second = traceObservations(concentrated(), { projectKey: PROJECT, asOf: AS_OF })
    expect(second.snapshot).toEqual(first.snapshot)
    expect(snapshotDigest(second.snapshot)).toBe(snapshotDigest(first.snapshot))
    expect(first.gaps).toEqual({
      foreignEvents: 0,
      afterAsOfEvents: 0,
      undatedEvents: 0,
      inferredChecks: 0,
      withheldAttempts: 0,
      droppedAttempts: 0,
      ambiguousModels: 0
    })
    expect(first.snapshot.sources).toEqual([{ id: 'pi-bolt.traces', coverage: 'complete' }])

    const thinned = snapshotOf(concentrated().slice(12))
    const { support } = supportFor(thinned, TRACE_ALTERNATING_FAILURES)
    expect(support.status).toBe('observation')
    expect(support.tasks.present).toBe(0)

    const partial = traceObservations(concentrated(), { projectKey: PROJECT, asOf: AS_OF })
    const withGap = {
      ...partial.snapshot,
      sources: [{ id: 'pi-bolt.traces', coverage: 'partial' as const }]
    }
    const gapSupport = supportFor(withGap, TRACE_ALTERNATING_FAILURES).support
    expect(codes(gapSupport)).toContain('sources_incomplete')

    const remodeled = concentrated().map((run) => ({
      ...run,
      events: run.events.map((entry) =>
        entry.type === 'launch' && !isModelB(entry)
          ? { ...entry, model: { provider: 'test', id: 'model-b' } }
          : entry
      )
    }))
    const report = analyzePattern({
      snapshot: snapshotOf(remodeled),
      pattern: TRACE_ALTERNATING_FAILURES,
      window: WINDOW,
      groupBy: ['model']
    })
    expect(report.groups.map(({ key }) => key.model)).toEqual(['model-b'])
  })

  it('never surfaces holdouts, withheld runs or another project', () => {
    const base = snapshotOf(concentrated())
    const holdout: TraceRunInput = { ...alternatingRun('sealed-1'), partition: 'holdout' }
    const withHoldout = snapshotOf([...concentrated(), holdout])
    const analyze = (snapshot: AnalysisSnapshot) =>
      analyzePattern({ snapshot, pattern: TRACE_ALTERNATING_FAILURES, window: WINDOW, groupBy: [] })
    expect(analyze(withHoldout)).toEqual(analyze(base))

    const withheld = traceObservations([alternatingRun('hidden-1')], {
      projectKey: PROJECT,
      asOf: AS_OF,
      withheldRuns: new Set(['hidden-1'])
    })
    expect(withheld.snapshot.observations).toEqual([])
    expect(withheld.gaps.withheldAttempts).toBe(1)
    expect(JSON.stringify(withheld.snapshot)).not.toContain('hidden-1')

    const foreignEvents = [
      ...traceRun('local-1', false).events,
      event(
        'foreign-1',
        5,
        { type: 'check', check: 'unit', status: 'failed', evidence: [] },
        { project: 'project-2', run: 'local-1' }
      )
    ]
    const foreign = traceObservations([{ ...traceRun('local-1', false), events: foreignEvents }], {
      projectKey: PROJECT,
      asOf: AS_OF
    })
    expect(foreign.gaps.foreignEvents).toBe(1)
    expect(foreign.snapshot.sources).toEqual([{ id: 'pi-bolt.traces', coverage: 'partial' }])
    expect(foreign.snapshot.observations).toHaveLength(1)
  })

  it('keeps gaps unknown instead of absent, and later events invisible', () => {
    const partialRun: TraceRunInput = {
      events: [
        launch('p-launch', 0, 'partial-1', 'attempt-1', 'model-a'),
        check('p-c1', 10, 'partial-1', 'unit', 'failed', 'attempt-1', { coverage: 'partial' })
      ],
      cohort: COHORT,
      familyId: 'family-partial-1'
    }
    const inferredRun: TraceRunInput = {
      events: [
        launch('i-launch', 0, 'inferred-1', 'attempt-1', 'model-a'),
        check('i-c1', 10, 'inferred-1', 'unit', 'failed', 'attempt-1', { basis: 'inferred' }),
        check('i-c2', 20, 'inferred-1', 'unit', 'failed', 'attempt-1', { basis: 'inferred' })
      ],
      cohort: COHORT,
      familyId: 'family-inferred-1'
    }
    const result = traceObservations([partialRun, inferredRun], {
      projectKey: PROJECT,
      asOf: AS_OF
    })
    expect(result.gaps.inferredChecks).toBe(2)
    for (const observation of result.snapshot.observations) {
      const repeated = observation.signals.find(
        ({ pattern }) => pattern.id === TRACE_REPEATED_FAILURE.id
      )
      expect(repeated?.presence).toBe('unknown')
    }

    const future = [
      ...traceRun('future-1', false).events,
      check('future-late', 7200, 'future-1', 'unit', 'failed')
    ]
    const withFuture = traceObservations([{ ...traceRun('future-1', false), events: future }], {
      projectKey: PROJECT,
      asOf: AS_OF
    })
    const without = snapshotOf([traceRun('future-1', false)])
    expect(withFuture.gaps.afterAsOfEvents).toBe(1)
    expect(withFuture.snapshot.observations[0]?.outcome).toEqual(without.observations[0]?.outcome)
    expect(
      withFuture.snapshot.observations[0]?.signals.find(
        ({ pattern }) => pattern.id === TRACE_REPEATED_FAILURE.id
      )
    ).toEqual(
      without.observations[0]?.signals.find(
        ({ pattern }) => pattern.id === TRACE_REPEATED_FAILURE.id
      )
    )
  })
})

function isModelB(entry: TrajectoryEvent): boolean {
  return (
    entry.type === 'launch' && !isTrajectoryUnknown(entry.model) && entry.model.id === 'model-b'
  )
}
