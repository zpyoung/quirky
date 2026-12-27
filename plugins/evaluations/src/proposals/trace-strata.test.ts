import { describe, expect, it } from 'vitest'
import { deriveTraceAttemptFacts } from '@quirky/plugin-sdk/trace-patterns'
import type { TrajectoryBody, TrajectoryEvent } from '@quirky/plugin-sdk/trajectory'
import { findConfounders } from './confounders'
import { analyzePattern, type PatternGroup } from './pattern-cohorts'
import { assessPatternSupport } from './pattern-support'
import { SUPPORT_POLICY } from './proposal-fixtures'
import { TRACE_SETTINGS } from './pattern-analysis'
import { snapshotDigest } from './run-observation'
import type { AnalysisSnapshot, GroupDimension, PatternRef } from './run-observation'
import {
  traceObservationsFromRecords,
  TRACE_EVICTION_RECOVERY,
  TRACE_REPEATED_TOOL_FAILURE
} from './trace-observations'
import type { HeldRecord } from '../work-evidence/work-evidence-store'

const BASE = Date.UTC(2026, 0, 1, 10, 0, 0)
const AS_OF = BASE + 3_600_000
const WINDOW = { from: BASE, to: AS_OF }
const PROJECT = 'project-1'
const COHORT = { projectKey: PROJECT, taskClass: 'concurrency', risk: 'high' }
const at = (seconds: number): string => new Date(BASE + seconds * 1000).toISOString()

type Patch = {
  run?: string
  attempt?: string
  branch?: string | null
  context?: unknown
}

function event(
  id: string,
  seconds: number,
  body: TrajectoryBody,
  patch: Patch = {}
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
      branch: patch.branch === undefined ? null : patch.branch,
      turn: null
    },
    actor: { kind: 'host', id: null },
    span: `span:${id}`,
    parentSpan: null,
    provenance: { producer: 'test', producerVersion: '1', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] },
    ...(patch.context === undefined ? {} : { context: patch.context }),
    ...body
  } as unknown as TrajectoryEvent
}

const launch = (
  id: string,
  seconds: number,
  run: string,
  model: string,
  branch: string | null = null
) =>
  event(
    id,
    seconds,
    {
      type: 'launch',
      agent: 'pi-bolt',
      model: { provider: 'test', id: model },
      origin: { kind: 'new' }
    },
    { run, branch }
  )

const toolFailure = (id: string, seconds: number, run: string, branch: string | null = null) =>
  event(
    id,
    seconds,
    {
      type: 'tool',
      call: `call:${id}`,
      name: 'bash',
      phase: 'ended',
      outcome: 'failure',
      durationMs: 1
    },
    { run, branch }
  )

const check = (
  id: string,
  seconds: number,
  run: string,
  status: 'passed' | 'failed',
  branch: string | null = null
) => event(id, seconds, { type: 'check', check: 'unit', status, evidence: [] }, { run, branch })

const resultAt = (id: string, seconds: number, run: string, kind: string) =>
  event(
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
    {
      run,
      branch: 'main',
      context: {
        version: 1,
        result: { kind, output: 'diag-out', source: 'diag-1', revision: 'rev-1', characters: 8000 }
      }
    }
  )

const usageAt = (id: string, seconds: number, run: string, evicted: string[]) =>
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
      cost: { currency: 'USD', micros: '100', quality: 'reported' }
    },
    {
      run,
      branch: 'main',
      context: {
        version: 1,
        request: {
          segments: [],
          messages: 1,
          shared: { unknown: 'not_reported' },
          evicted
        }
      }
    }
  )

function recordOf(run: string, events: TrajectoryEvent[]): HeldRecord {
  const facts = deriveTraceAttemptFacts(events, 'attempt-1', run)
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
    attempts: [
      {
        id: 'attempt-1',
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
          attempt: 'attempt-1',
          events: events.length,
          lost: 0,
          retainUntil: AS_OF + 86_400_000,
          spend: { requests: 0, unpriced: 0, prices: [] },
          interventions: 0,
          ...(facts === null ? {} : { facts })
        },
        spend: { unknown: 'not_reported' as const }
      }
    ],
    claims: { count: 0, first: { unknown: 'not_reported' }, newest: { unknown: 'not_reported' } },
    corrections: { unknown: 'not_reported' },
    interventions: { unknown: 'not_reported' },
    elapsedMs: { unknown: 'not_reported' },
    pullRequests: { unknown: 'not_reported' },
    conflicts: 0
  }
}

function snapshotOf(records: HeldRecord[]): AnalysisSnapshot {
  return traceObservationsFromRecords(records, {
    projectKey: PROJECT,
    asOf: AS_OF,
    cohortOf: (sessionId) => ({
      cohort: COHORT,
      familyId: `family-${(sessionId ?? '').replace('session-', '')}`
    })
  }).snapshot
}

function groupsOf(
  snapshot: AnalysisSnapshot,
  pattern: PatternRef,
  groupBy: GroupDimension[],
  contrast?: { kind: 'intervention'; taken: string; instead: string }
) {
  return analyzePattern({
    snapshot,
    pattern,
    window: WINDOW,
    groupBy,
    ...(contrast ? { contrast } : {})
  }).groups
}

const supportOf = (group: PatternGroup) =>
  assessPatternSupport(group, findConfounders(group, 0.3), SUPPORT_POLICY)

const codesOf = (group: PatternGroup) => supportOf(group).reasons.map(({ code }) => code)

describe('FAB-78 trace strata and hypotheses', () => {
  it('supports repeated tool failure only in the model stratum where it concentrates', () => {
    const toolRun = (run: string, model: string, failing: boolean) =>
      recordOf(run, [
        launch(`${run}-launch`, 0, run, model),
        toolFailure(`${run}-t1`, 10, run),
        toolFailure(`${run}-t2`, 20, run),
        check(`${run}-c1`, 30, run, failing ? 'failed' : 'passed')
      ])
    const cleanRun = (run: string, model: string) =>
      recordOf(run, [launch(`${run}-launch`, 0, run, model), check(`${run}-c1`, 20, run, 'passed')])
    const snapshot = snapshotOf([
      ...Array.from({ length: 12 }, (_, index) => toolRun(`a-miss-${index}`, 'model-a', true)),
      ...Array.from({ length: 12 }, (_, index) => cleanRun(`a-clean-${index}`, 'model-a')),
      ...Array.from({ length: 12 }, (_, index) => toolRun(`b-retry-${index}`, 'model-b', false)),
      ...Array.from({ length: 12 }, (_, index) => cleanRun(`b-clean-${index}`, 'model-b'))
    ])
    const groups = groupsOf(snapshot, TRACE_REPEATED_TOOL_FAILURE, ['model'])
    expect(groups).toHaveLength(2)
    const groupA = groups.find(({ key }) => key.model === 'model-a')
    const groupB = groups.find(({ key }) => key.model === 'model-b')
    if (groupA === undefined || groupB === undefined) {
      throw new Error('group_missing')
    }
    expect(groupA.tasks).toEqual({ present: 12, absent: 12, unknown: 0 })
    expect(groupA.outcomes).toMatchObject({
      present: { failed: 12, succeeded: 0 },
      absent: { failed: 0, succeeded: 12 }
    })
    expect(supportOf(groupA)).toMatchObject({ status: 'supported' })
    expect(supportOf(groupA).supportingRunIds).toHaveLength(12)
    expect(supportOf(groupA).contraryRunIds).toHaveLength(0)
    expect(groupB.outcomes).toMatchObject({
      present: { failed: 0, succeeded: 12 },
      absent: { failed: 0, succeeded: 12 }
    })
    expect(supportOf(groupB)).toMatchObject({ status: 'observation' })
    // Equal point estimates on 12+12 tasks do not prove an exact null: the interval stays
    // wider than the tolerance, so the benign stratum is refused as uncertain, never as proven equal.
    expect(supportOf(groupB).effect?.relation).toBe('uncertain')
    expect(codesOf(groupB)).toContain('effect_uncertain')
    expect(codesOf(groupB)).not.toContain('harm_supported')
    expect(supportOf(groupB).contraryRunIds).toHaveLength(12)
  })

  it('supports eviction recovery, and keeps it unknown when context is unrecorded', () => {
    const evictRun = (run: string, failing: boolean) =>
      recordOf(run, [
        launch(`${run}-launch`, 0, run, 'model-a', 'main'),
        resultAt(`${run}-r1`, 10, run, 'read'),
        usageAt(`${run}-u1`, 20, run, ['diag-out']),
        resultAt(`${run}-r2`, 30, run, 'recall'),
        usageAt(`${run}-u2`, 40, run, ['diag-out']),
        resultAt(`${run}-r3`, 50, run, 'recall'),
        check(`${run}-c1`, 60, run, failing ? 'failed' : 'passed', 'main')
      ])
    const cleanRun = (run: string) =>
      recordOf(run, [
        launch(`${run}-launch`, 0, run, 'model-a', 'main'),
        resultAt(`${run}-r1`, 10, run, 'read'),
        check(`${run}-c1`, 20, run, 'passed', 'main')
      ])
    const snapshot = snapshotOf([
      ...Array.from({ length: 12 }, (_, index) => evictRun(`evict-${index}`, true)),
      ...Array.from({ length: 12 }, (_, index) => cleanRun(`steady-${index}`))
    ])
    const [group] = groupsOf(snapshot, TRACE_EVICTION_RECOVERY, [])
    if (group === undefined) {
      throw new Error('group_missing')
    }
    expect(group.tasks).toEqual({ present: 12, absent: 12, unknown: 0 })
    expect(supportOf(group)).toMatchObject({ status: 'supported' })

    const unknownRun = (run: string) =>
      recordOf(run, [
        launch(`${run}-launch`, 0, run, 'model-a', 'main'),
        resultAt(`${run}-r1`, 10, run, 'read'),
        event(
          `${run}-u1`,
          20,
          {
            type: 'usage',
            inference: `${run}-u1`,
            model: { provider: 'test', id: 'model-a' },
            retryOf: null,
            charge: 'new',
            tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
            cost: { currency: 'USD', micros: '100', quality: 'reported' }
          },
          { run, branch: 'main', context: { unknown: 'context_not_reported' } }
        ),
        resultAt(`${run}-r2`, 30, run, 'recall'),
        check(`${run}-c1`, 40, run, 'passed', 'main')
      ])
    const unknownSnapshot = snapshotOf(
      Array.from({ length: 12 }, (_, index) => unknownRun(`unknown-${index}`))
    )
    const [unknownGroup] = groupsOf(unknownSnapshot, TRACE_EVICTION_RECOVERY, [])
    if (unknownGroup === undefined) {
      throw new Error('group_missing')
    }
    expect(unknownGroup.tasks).toEqual({ present: 0, absent: 0, unknown: 12 })
    expect(supportOf(unknownGroup)).toMatchObject({ status: 'observation' })
    expect(codesOf(unknownGroup)).toContain('coverage_below_minimum')
  })

  it('compares context reset with retry after repeated tool failures', () => {
    const resetRun = (run: string) =>
      recordOf(run, [
        launch(`${run}-launch`, 0, run, 'model-a'),
        toolFailure(`${run}-t1`, 10, run),
        toolFailure(`${run}-t2`, 20, run),
        event(
          `${run}-cx`,
          30,
          {
            type: 'compaction',
            trigger: 'automatic',
            tokensBefore: 1000,
            tokensAfter: 100,
            outcome: 'success'
          },
          { run }
        ),
        check(`${run}-c1`, 40, run, 'passed')
      ])
    const retryRun = (run: string) =>
      recordOf(run, [
        launch(`${run}-launch`, 0, run, 'model-a'),
        toolFailure(`${run}-t1`, 10, run),
        toolFailure(`${run}-t2`, 20, run),
        toolFailure(`${run}-t3`, 30, run),
        check(`${run}-c1`, 40, run, 'failed')
      ])
    const snapshot = snapshotOf([
      ...Array.from({ length: 12 }, (_, index) => resetRun(`reset-${index}`)),
      ...Array.from({ length: 12 }, (_, index) => retryRun(`retry-${index}`))
    ])
    const [group] = groupsOf(snapshot, TRACE_REPEATED_TOOL_FAILURE, [], {
      kind: 'intervention',
      taken: 'context-reset',
      instead: 'retry'
    })
    if (group === undefined) {
      throw new Error('group_missing')
    }
    expect(group.tasks).toEqual({ present: 12, absent: 12, unknown: 0 })
    expect(group.outcomes).toMatchObject({
      present: { succeeded: 12, failed: 0 },
      absent: { succeeded: 0, failed: 12 }
    })
  })

  it('groups production trace analysis by model', () => {
    expect(TRACE_SETTINGS.groupBy).toContain('model')
  })

  it('goes stale when the trace source is withheld after a finding was stored', () => {
    const records = Array.from({ length: 2 }, (_, index) =>
      recordOf(`kept-${index}`, [
        launch(`kept-${index}-launch`, 0, `kept-${index}`, 'model-a'),
        check(`kept-${index}-c1`, 10, `kept-${index}`, 'passed')
      ])
    )
    const before = snapshotOf(records)
    const after = traceObservationsFromRecords(records, {
      projectKey: PROJECT,
      asOf: AS_OF,
      cohortOf: (sessionId) => ({
        cohort: COHORT,
        familyId: `family-${(sessionId ?? '').replace('session-', '')}`
      }),
      withheldCollections: new Set(records.map(({ id }) => id))
    })
    expect(before.observations).toHaveLength(2)
    expect(after.gaps.withheldAttempts).toBe(2)
    expect(after.snapshot.observations).toHaveLength(0)
    expect(snapshotDigest(after.snapshot)).not.toBe(snapshotDigest(before))
  })
})
