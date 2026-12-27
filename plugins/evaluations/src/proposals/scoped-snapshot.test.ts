import { deriveTraceAttemptFacts, traceAttemptFactsWire } from '@quirky/plugin-sdk/trace-patterns'
import type { TrajectoryBody, TrajectoryEvent } from '@quirky/plugin-sdk/trajectory'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openDatasetFixture } from '../contracts/dataset-fixture'
import { fixtureStage } from '../contracts/run-history-fixture'
import { canonicalDigest } from '../evidence/canonical-digest'
import { WorkEvidenceStore } from '../work-evidence/work-evidence-store'
import { observation, snapshotOf as fixtureSnapshot } from './proposal-fixtures'
import type { AnalysisSnapshot, RunObservation } from './run-observation'
import { scopedSnapshot } from './scoped-snapshot'
import type { LineageIds } from './trace-lineage'
import { TRACE_REPEATED_FAILURE } from './trace-observations'

const PROJECT = 'project:shop'
const NOW = 10_000
const COHORT = { projectKey: PROJECT, taskClass: 'review', risk: 'low' }
const HIDDEN: LineageIds = { live: new Set(), hidden: new Set(['run:run-hidden']) }

const hoisted = vi.hoisted(() => ({ snapshot: null as AnalysisSnapshot | null }))
vi.mock('./observation-source', () => ({ observeProject: () => hoisted.snapshot }))

type Fixture = Awaited<ReturnType<typeof openDatasetFixture>>
/** The real pipeline source id observeProject stamps, so coverage assertions read it back. */
function seededSnapshot(observations: RunObservation[]) {
  return fixtureSnapshot(observations, {
    sources: [{ id: 'pipelines.runs', coverage: 'complete' }]
  })
}

let fixture: Fixture

beforeEach(async () => {
  fixture = await openDatasetFixture()
})

afterEach(() => {
  fixture.db.close()
})

function event(id: string, seconds: number, body: TrajectoryBody, run: string): TrajectoryEvent {
  // SAFETY: envelope and body are disjoint by construction; only their intersection typechecks.
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'log-1', epoch: 'epoch-1', sequence: 1 },
    observedAt: new Date(seconds * 1000).toISOString(),
    scope: {
      project: PROJECT,
      host: 'host-1',
      objectiveRevision: 'goal-1',
      session: 'session-1',
      run,
      attempt: 'attempt-1',
      branch: null,
      turn: null
    },
    actor: { kind: 'host', id: null },
    span: `span:${id}`,
    parentSpan: null,
    provenance: { producer: 'test', producerVersion: '1', basis: 'observed' },
    snapshot: null,
    coverage: { status: 'complete', missing: [] },
    ...body
  } as unknown as TrajectoryEvent
}

function saveTrace(run: string, sessionId: string): void {
  const events = [
    event(
      `${run}-launch`,
      0,
      {
        type: 'launch',
        agent: 'pi-bolt',
        model: { provider: 'test', id: 'model-a' },
        origin: { kind: 'new' }
      },
      run
    ),
    event(`${run}-c1`, 10, { type: 'check', check: 'unit', status: 'failed', evidence: [] }, run),
    event(`${run}-c2`, 20, { type: 'check', check: 'unit', status: 'failed', evidence: [] }, run),
    event(`${run}-c3`, 30, { type: 'check', check: 'unit', status: 'failed', evidence: [] }, run)
  ]
  const facts = deriveTraceAttemptFacts(events, 'attempt-1', run)
  const record = {
    version: 1 as const,
    id: `chat:${sessionId}`,
    source: 'chat' as const,
    run: {
      sessionId,
      workspaceId: null,
      workspaceKind: null,
      createdAt: 0,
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
        startedAt: 0,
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
          retainUntil: 3_600_000,
          spend: { requests: 0, unpriced: 0, prices: [] },
          interventions: 0,
          ...(facts === null ? {} : { facts: traceAttemptFactsWire(facts) })
        },
        spend: { unknown: 'not_reported' as const }
      }
    ],
    claims: { count: 0, first: { unknown: 'not_reported' }, newest: { unknown: 'not_reported' } },
    corrections: { unknown: 'not_reported' },
    interventions: { unknown: 'not_reported' },
    elapsedMs: { unknown: 'not_reported' },
    pullRequests: { unknown: 'not_reported' }
  }
  new WorkEvidenceStore(fixture.db, PROJECT).save(record, canonicalDigest('work-record', record), 0)
}

function stageFor(runId: string, sessionId: string): void {
  const base = fixtureStage()
  const session = base.sessions[0]
  if (session === undefined) {
    throw new Error('stage_session_missing')
  }
  fixture.db.db
    .prepare(
      'INSERT INTO observed_stages(project_key, run_id, ordinal, stage_id, stage_json) VALUES (?, ?, 0, ?, ?)'
    )
    .run(
      PROJECT,
      runId,
      'build',
      JSON.stringify(fixtureStage({ sessions: [{ ...session, sessionId }] }))
    )
}

function pipelineRun(id: string, taskId: string, runId: string, attempt = 1): RunObservation {
  return observation(id, { cohort: COHORT, taskId, runId, attempt, signals: [] })
}

function traceEvidenceId(sessionId: string): string {
  return `trace_evidence_${canonicalDigest('trace-evidence', [
    PROJECT,
    `chat:${sessionId}`,
    'attempt-1'
  ]).slice(0, 40)}`
}

describe('scopedSnapshot holdout filtering', () => {
  it('drops a whole task with a hidden run and marks the pipeline source partial', () => {
    hoisted.snapshot = seededSnapshot([
      pipelineRun('visible', 'task-visible', 'run-visible'),
      pipelineRun('hidden-a', 'task-hidden', 'run-hidden'),
      pipelineRun('hidden-b', 'task-hidden', 'run-hidden-2', 2)
    ])
    const snapshot = scopedSnapshot(fixture.db, PROJECT, NOW, HIDDEN)
    expect(snapshot?.observations.map(({ runId }) => runId)).toEqual(['run-visible'])
    expect(snapshot?.sources.find(({ id }) => id === 'pipelines.runs')?.coverage).toBe('partial')
  })

  it.each([true, false])(
    'never merges a session spanning visible and hidden runs, visible first: %s',
    (visibleFirst) => {
      stageFor('run-visible', 'session-shared')
      stageFor('run-hidden', 'session-shared')
      saveTrace('shared-1', 'session-shared')
      const visible = pipelineRun('visible', 'task-visible', 'run-visible')
      const hidden = pipelineRun('hidden', 'task-hidden', 'run-hidden')
      hoisted.snapshot = seededSnapshot(visibleFirst ? [visible, hidden] : [hidden, visible])
      const snapshot = scopedSnapshot(fixture.db, PROJECT, NOW, HIDDEN)
      expect(snapshot?.observations.map(({ runId }) => runId)).toEqual(['run-visible'])
      const landed = snapshot?.observations.find(({ runId }) => runId === 'run-visible')
      expect(landed?.signals.some(({ pattern }) => pattern.id === TRACE_REPEATED_FAILURE.id)).toBe(
        false
      )
      expect(
        snapshot?.observations.some(
          ({ evidence }) => evidence.id === traceEvidenceId('session-shared')
        )
      ).toBe(false)
    }
  )

  it('never merges a session spanning two runs of one task', () => {
    stageFor('run-a1', 'session-twice')
    stageFor('run-a2', 'session-twice')
    saveTrace('twice-1', 'session-twice')
    hoisted.snapshot = seededSnapshot([
      pipelineRun('a1', 'task-a', 'run-a1'),
      pipelineRun('a2', 'task-a', 'run-a2', 2)
    ])
    const snapshot = scopedSnapshot(fixture.db, PROJECT, NOW, HIDDEN)
    expect(
      snapshot?.observations.some(({ signals }) =>
        signals.some(({ pattern }) => pattern.id === TRACE_REPEATED_FAILURE.id)
      )
    ).toBe(false)
    expect(
      snapshot?.observations.some(
        ({ evidence }) => evidence.id === traceEvidenceId('session-twice')
      )
    ).toBe(false)
  })

  it('still merges a session joined to exactly one visible run', () => {
    stageFor('run-visible', 'session-landed')
    saveTrace('landed-1', 'session-landed')
    hoisted.snapshot = seededSnapshot([pipelineRun('visible', 'task-visible', 'run-visible')])
    const snapshot = scopedSnapshot(fixture.db, PROJECT, NOW, HIDDEN)
    const landed = snapshot?.observations.find(({ runId }) => runId === 'run-visible')
    expect(
      landed?.signals.some(
        ({ pattern, presence }) =>
          pattern.id === TRACE_REPEATED_FAILURE.id && presence === 'present'
      )
    ).toBe(true)
    expect(snapshot?.sources.find(({ id }) => id === 'pipelines.runs')?.coverage).toBe('complete')
  })

  it('withholds a sibling session trace on another run of a contaminated task', () => {
    stageFor('run-hidden', 'session-hidden')
    stageFor('run-sibling', 'session-sibling')
    saveTrace('sibling-1', 'session-sibling')
    hoisted.snapshot = seededSnapshot([
      pipelineRun('hidden', 'task-hidden', 'run-hidden'),
      pipelineRun('sibling', 'task-hidden', 'run-sibling', 2),
      pipelineRun('visible', 'task-visible', 'run-visible')
    ])
    const snapshot = scopedSnapshot(fixture.db, PROJECT, NOW, HIDDEN)
    expect(snapshot?.observations.map(({ runId }) => runId)).toEqual(['run-visible'])
    expect(
      snapshot?.observations.some(
        ({ evidence }) => evidence.id === traceEvidenceId('session-sibling')
      )
    ).toBe(false)
  })
})
