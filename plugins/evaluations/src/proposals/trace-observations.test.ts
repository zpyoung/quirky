import { describe, expect, it } from 'vitest'
import { deriveTraceAttemptFacts } from '@quirky/plugin-sdk/trace-patterns'
import type {
  TrajectoryBody,
  TrajectoryEvent,
  TrajectoryOrigin
} from '@quirky/plugin-sdk/trajectory'
import { findConfounders } from './confounders'
import { analyzePattern } from './pattern-cohorts'
import { assessPatternSupport } from './pattern-support'
import { observation, snapshotOf as fixtureSnapshotOf, SUPPORT_POLICY } from './proposal-fixtures'
import { snapshotDigest, type AnalysisSnapshot, type PatternRef } from './run-observation'
import {
  mergeTraceIntoPipeline,
  traceObservationsFromRecords,
  TRACE_ALTERNATING_FAILURES,
  TRACE_REPEATED_FAILURE,
  type TraceRecordOptions
} from './trace-observations'
import type { HeldRecord } from '../work-evidence/work-evidence-store'

const BASE = Date.UTC(2026, 0, 1, 10, 0, 0)
const AS_OF = BASE + 3_600_000
const WINDOW = { from: BASE, to: AS_OF }
const PROJECT = 'project-1'
const COHORT = { projectKey: PROJECT, taskClass: 'concurrency', risk: 'high' }
const at = (seconds: number): string => new Date(BASE + seconds * 1000).toISOString()

function event(
  id: string,
  seconds: number,
  body: TrajectoryBody,
  patch: {
    run?: string
    attempt?: string
    basis?: 'observed' | 'inferred'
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
      project: PROJECT,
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

const usage = (
  id: string,
  seconds: number,
  run: string,
  micros: number,
  model = 'model-a'
): TrajectoryEvent =>
  event(
    id,
    seconds,
    {
      type: 'usage',
      inference: id,
      model: { provider: 'test', id: model },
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

type AttemptEvents = { attempt: string; events: TrajectoryEvent[] }

/** A held work record as the host import stored it, facts derived from the granted events. */
function recordOf(run: string, attempts: AttemptEvents[]): HeldRecord {
  const all = attempts.flatMap(({ events }) => events)
  return {
    version: 1,
    id: `collection-${run}`,
    source: 'chat',
    run: {
      sessionId: `session-${run}`,
      workspaceId: null,
      workspaceKind: null,
      createdAt: BASE,
      continues: null,
      askedBy: null,
      delegatedBy: null,
      startedFreshFrom: null
    },
    task: null,
    rules: {},
    configurations: [
      {
        id: 'cfg-1',
        harness: 'pi-bolt',
        version: 'harness-1',
        engineVersion: 'tool-1',
        platform: null,
        modules: []
      }
    ],
    attempts: attempts.map(({ attempt, events }) => {
      const facts = deriveTraceAttemptFacts(all, attempt, run)
      return {
        id: attempt,
        agent: 'pi-bolt',
        startedAt: BASE,
        origin: 'new' as const,
        parent: null,
        end: 'completed' as const,
        configuration: 'cfg-1',
        trace: {
          state: 'recorded' as const,
          collection: `collection-${run}`,
          run,
          attempt,
          events: events.length,
          lost: 0,
          retainUntil: AS_OF + 86_400_000,
          spend: { requests: 0, unpriced: 0, prices: [] },
          interventions: 0,
          ...(facts === null ? {} : { facts })
        },
        spend: { unknown: 'not_reported' as const }
      }
    }),
    claims: { count: 0, first: { unknown: 'not_reported' }, newest: { unknown: 'not_reported' } },
    corrections: { unknown: 'not_reported' },
    interventions: { unknown: 'not_reported' },
    elapsedMs: { unknown: 'not_reported' },
    pullRequests: { unknown: 'not_reported' },
    conflicts: 0
  }
}

function traceRun(run: string, failing: boolean, model = 'model-a'): HeldRecord {
  return recordOf(run, [
    {
      attempt: 'attempt-1',
      events: [
        launch(`${run}-launch`, 0, run, 'attempt-1', model),
        usage(`${run}-u1`, 10, run, 400, model),
        check(`${run}-c1`, 20, run, 'unit', 'failed'),
        check(`${run}-c2`, 30, run, 'unit', 'failed'),
        usage(`${run}-u2`, 40, run, 600, model),
        check(`${run}-c3`, 50, run, 'unit', failing ? 'failed' : 'passed')
      ]
    }
  ])
}

function cleanRun(run: string, failing: boolean): HeldRecord {
  return recordOf(run, [
    {
      attempt: 'attempt-1',
      events: [
        launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
        check(`${run}-c1`, 20, run, 'unit', 'passed'),
        ...(failing ? [check(`${run}-c2`, 30, run, 'unit', 'failed')] : [])
      ]
    }
  ])
}

function alternatingRun(run: string): HeldRecord {
  return recordOf(run, [
    {
      attempt: 'attempt-1',
      events: [
        launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
        check(`${run}-c1`, 10, run, 'unit', 'failed'),
        check(`${run}-c2`, 20, run, 'lint', 'failed'),
        check(`${run}-c3`, 30, run, 'unit', 'failed'),
        check(`${run}-c4`, 40, run, 'lint', 'failed'),
        check(`${run}-c5`, 50, run, 'unit', 'failed')
      ]
    }
  ])
}

function snapshotOf(
  records: readonly HeldRecord[],
  extra: Partial<TraceRecordOptions> = {}
): AnalysisSnapshot {
  return traceObservationsFromRecords(records, {
    projectKey: PROJECT,
    asOf: AS_OF,
    cohortOf: (sessionId) => ({
      cohort: COHORT,
      familyId: `family-${(sessionId ?? '').replace('session-', '')}`
    }),
    ...extra
  }).snapshot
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
    expect(codes(repeated.support)).toContain('effect_uncertain')

    const concentrated = [
      ...Array.from({ length: 12 }, (_, index) => alternatingRun(`missed-${index}`)),
      ...Array.from({ length: 40 }, (_, index) => cleanRun(`clean-${index}`, index < 2))
    ]
    const { group, support } = supportFor(snapshotOf(concentrated), TRACE_ALTERNATING_FAILURES)
    expect(support).toMatchObject({
      status: 'supported',
      tasks: { present: 12, absent: 40 },
      outcomes: { present: { failed: 12 }, absent: { failed: 2, succeeded: 38 } }
    })
    expect(group.supportingRunIds).toHaveLength(12)
    expect(support.contraryRunIds).toHaveLength(2)
    expect(support.contraryRunIds.every((id) => id.includes(':collection-clean-'))).toBe(true)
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
    const resetRun = (run: string): HeldRecord =>
      recordOf(run, [
        {
          attempt: 'attempt-1',
          events: [
            launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
            check(`${run}-c1`, 10, run, 'unit', 'failed'),
            check(`${run}-c2`, 20, run, 'unit', 'failed')
          ]
        },
        {
          attempt: 'attempt-2',
          events: [
            launch(`${run}-launch-2`, 30, run, 'attempt-2', 'model-a', {
              kind: 'reset',
              parent: { host: 'host-1', session: 'session-1', run, attempt: 'attempt-1' },
              at: `${run}-c2`
            }),
            check(`${run}-c3`, 40, run, 'unit', 'passed', 'attempt-2')
          ]
        }
      ])
    const retryRun = (run: string): HeldRecord =>
      recordOf(run, [
        {
          attempt: 'attempt-1',
          events: [
            launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
            check(`${run}-c1`, 10, run, 'unit', 'failed'),
            check(`${run}-c2`, 20, run, 'unit', 'failed'),
            check(`${run}-c3`, 30, run, 'unit', 'failed')
          ]
        }
      ])
    const { group } = supportFor(
      snapshotOf([
        ...Array.from({ length: 12 }, (_, index) => resetRun(`reset-${index}`)),
        ...Array.from({ length: 12 }, (_, index) => retryRun(`retry-${index}`))
      ]),
      TRACE_REPEATED_FAILURE,
      { kind: 'intervention', taken: 'context-reset', instead: 'retry' }
    )
    expect(group.tasks).toEqual({ present: 12, absent: 12, unknown: 0 })
    expect(group.outcomes.present).toMatchObject({ succeeded: 12, failed: 0 })
    expect(group.outcomes.absent).toMatchObject({ succeeded: 0, failed: 12 })
  })

  it('counts gathering context after a failure as its own response, apart from retrying', () => {
    const readTool = (id: string, seconds: number, run: string): TrajectoryEvent => ({
      ...event(
        id,
        seconds,
        {
          type: 'tool',
          call: `call:${id}`,
          name: 'read',
          phase: 'ended',
          outcome: 'success',
          durationMs: 1
        },
        { run }
      ),
      context: {
        version: 1,
        result: {
          kind: 'read',
          output: `out-${id}`,
          source: `src-${id}`,
          revision: 'rev-1',
          characters: 10
        }
      }
    })
    const researchRun = (run: string): HeldRecord =>
      recordOf(run, [
        {
          attempt: 'attempt-1',
          events: [
            launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
            check(`${run}-c1`, 10, run, 'unit', 'failed'),
            check(`${run}-c2`, 20, run, 'unit', 'failed'),
            readTool(`${run}-read`, 25, run),
            check(`${run}-c3`, 30, run, 'unit', 'passed')
          ]
        }
      ])
    const retryRun = (run: string): HeldRecord =>
      recordOf(run, [
        {
          attempt: 'attempt-1',
          events: [
            launch(`${run}-launch`, 0, run, 'attempt-1', 'model-a'),
            check(`${run}-c1`, 10, run, 'unit', 'failed'),
            check(`${run}-c2`, 20, run, 'unit', 'failed'),
            check(`${run}-c3`, 30, run, 'unit', 'failed')
          ]
        }
      ])
    const [observation] = snapshotOf([researchRun('researched-1')]).observations
    expect(
      observation?.signals.find((signal) => signal.pattern.id === TRACE_REPEATED_FAILURE.id)
    ).toMatchObject({ presence: 'present', intervention: 'research' })
    const { group } = supportFor(
      snapshotOf([
        ...Array.from({ length: 12 }, (_, index) => researchRun(`researched-${index}`)),
        ...Array.from({ length: 12 }, (_, index) => retryRun(`retried-${index}`))
      ]),
      TRACE_REPEATED_FAILURE,
      { kind: 'intervention', taken: 'retry', instead: 'research' }
    )
    expect(group.tasks).toEqual({ present: 12, absent: 12, unknown: 0 })
    expect(group.outcomes.present).toMatchObject({ succeeded: 0, failed: 12 })
    expect(group.outcomes.absent).toMatchObject({ succeeded: 12, failed: 0 })
  })
})

describe('snapshot discipline', () => {
  const concentrated = (): HeldRecord[] => [
    ...Array.from({ length: 12 }, (_, index) => alternatingRun(`missed-${index}`)),
    ...Array.from({ length: 40 }, (_, index) => cleanRun(`clean-${index}`, index < 2))
  ]

  it('repeats identically, drops support when a source is removed, and regroups on a new model', () => {
    const first = traceObservationsFromRecords(concentrated(), {
      projectKey: PROJECT,
      asOf: AS_OF,
      cohortOf: (sessionId) => ({ cohort: COHORT, familyId: `family-${sessionId ?? ''}` })
    })
    const second = traceObservationsFromRecords(concentrated(), {
      projectKey: PROJECT,
      asOf: AS_OF,
      cohortOf: (sessionId) => ({ cohort: COHORT, familyId: `family-${sessionId ?? ''}` })
    })
    expect(second.snapshot).toEqual(first.snapshot)
    expect(snapshotDigest(second.snapshot)).toBe(snapshotDigest(first.snapshot))
    expect(first.gaps).toEqual({ withheldAttempts: 0, droppedAttempts: 0, ambiguousModels: 0 })
    expect(first.snapshot.sources).toEqual([{ id: 'pi-bolt.traces', coverage: 'complete' }])

    const thinned = snapshotOf(concentrated().slice(12))
    const { support } = supportFor(thinned, TRACE_ALTERNATING_FAILURES)
    expect(support.status).toBe('observation')
    expect(support.tasks.present).toBe(0)

    const withGap: AnalysisSnapshot = {
      ...first.snapshot,
      sources: [{ id: 'pi-bolt.traces', coverage: 'partial' }]
    }
    const gapSupport = supportFor(withGap, TRACE_ALTERNATING_FAILURES).support
    expect(codes(gapSupport)).toContain('sources_incomplete')
  })

  it('regroups by the model the trace itself ran', () => {
    const runs = [
      ...Array.from({ length: 12 }, (_, index) => traceRun(`old-model-${index}`, true, 'model-a')),
      ...Array.from({ length: 12 }, (_, index) => traceRun(`new-model-${index}`, true, 'model-b'))
    ]
    const report = analyzePattern({
      snapshot: snapshotOf(runs),
      pattern: TRACE_REPEATED_FAILURE,
      window: WINDOW,
      groupBy: ['model']
    })
    expect(report.groups.map(({ key }) => key.model).sort()).toEqual(['model-a', 'model-b'])
  })

  it('never surfaces withheld collections', () => {
    const withheld = traceObservationsFromRecords([alternatingRun('hidden-1')], {
      projectKey: PROJECT,
      asOf: AS_OF,
      withheldCollections: new Set(['collection-hidden-1'])
    })
    expect(withheld.snapshot.observations).toEqual([])
    expect(withheld.gaps.withheldAttempts).toBe(1)
    expect(JSON.stringify(withheld.snapshot)).not.toContain('hidden-1')
  })

  it('merges joined trace signals into the pipeline attempt without duplicating it', () => {
    const pipeline = fixtureSnapshotOf([
      observation('joined', {
        cohort: { projectKey: PROJECT, taskClass: 'concurrency', risk: 'high' },
        taskId: 'task-joined',
        startedAt: BASE,
        endedAt: BASE + 120_000,
        outcome: { status: 'failed', observedAt: BASE + 120_000 }
      })
    ])
    const traced = traceObservationsFromRecords([traceRun('joined-1', true)], {
      projectKey: PROJECT,
      asOf: AS_OF
    })
    const unique = new Map([['session-joined-1', 'task-joined']])
    const merged = mergeTraceIntoPipeline(pipeline, traced, unique)
    expect(merged.observations).toHaveLength(1)
    const [joined] = merged.observations
    expect(joined?.taskId).toBe('task-joined')
    expect(
      joined?.signals.some(
        ({ pattern, presence }) =>
          pattern.id === TRACE_REPEATED_FAILURE.id && presence === 'present'
      )
    ).toBe(true)

    const ambiguous = mergeTraceIntoPipeline(pipeline, traced, new Map())
    expect(ambiguous.observations).toHaveLength(2)
  })

  it('keeps gaps unknown instead of absent, and drops future attempts', () => {
    const partial = recordOf('partial-1', [
      {
        attempt: 'attempt-1',
        events: [
          launch('p-launch', 0, 'partial-1', 'attempt-1', 'model-a'),
          check('p-c1', 10, 'partial-1', 'unit', 'failed', 'attempt-1', { coverage: 'partial' })
        ]
      }
    ])
    const inferred = recordOf('inferred-1', [
      {
        attempt: 'attempt-1',
        events: [
          launch('i-launch', 0, 'inferred-1', 'attempt-1', 'model-a'),
          check('i-c1', 10, 'inferred-1', 'unit', 'failed', 'attempt-1', { basis: 'inferred' }),
          check('i-c2', 20, 'inferred-1', 'unit', 'failed', 'attempt-1', { basis: 'inferred' })
        ]
      }
    ])
    const future = recordOf('future-1', [
      {
        attempt: 'attempt-1',
        events: [
          launch('f-launch', 7200, 'future-1', 'attempt-1', 'model-a'),
          check('f-c1', 7210, 'future-1', 'unit', 'passed')
        ]
      }
    ])
    const result = traceObservationsFromRecords([partial, inferred, future], {
      projectKey: PROJECT,
      asOf: AS_OF,
      cohortOf: (sessionId) => ({ cohort: COHORT, familyId: `family-${sessionId ?? ''}` })
    })
    expect(result.gaps.droppedAttempts).toBe(1)
    expect(result.snapshot.observations).toHaveLength(2)
    for (const observation of result.snapshot.observations) {
      const repeated = observation.signals.find(
        ({ pattern }) => pattern.id === TRACE_REPEATED_FAILURE.id
      )
      expect(repeated?.presence).toBe('unknown')
    }
  })
})
