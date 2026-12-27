import { deriveTraceAttemptFacts, traceAttemptFactsWire } from '@quirky/plugin-sdk/trace-patterns'
import type { TrajectoryBody, TrajectoryEvent } from '@quirky/plugin-sdk/trajectory'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { fixtureStage } from '../contracts/run-history-fixture'
import { smallCase } from '../contracts/dataset-fixture'
import type { EvaluationCase } from '../dataset/evaluation-case'
import { canonicalDigest } from '../evidence/canonical-digest'
import { expireTraces, WorkEvidenceStore } from '../work-evidence/work-evidence-store'
import {
  ANALYSIS_KIND,
  ANALYSIS_PLAN_DOCUMENT,
  analysisCatalog,
  analysisPlanSchema,
  SNAPSHOT_DOCUMENT
} from './analysis-record'
import { advanceAnalysis } from './analysis-run'
import { setSchedule, startWeekly } from './analysis-schedule'
import { openImprovements, PROJECT, repeatedFailures } from './improvement-scene.fixture'
import { scopedSnapshot } from './scoped-snapshot'
import { loadProposal, proposalKey } from './proposal-store'
import { catalogEntries } from './record-catalog'
import { ideaFor } from './change-idea'
import { analysisSnapshotSchema, type AnalysisSnapshot } from './run-observation'
import { lineageIdsFor } from './trace-lineage'
import { TRACE_REPEATED_FAILURE } from './trace-observations'

vi.mock('./observation-source', () => ({ observeProject: () => repeatedFailures() }))

type Scene = Awaited<ReturnType<typeof openImprovements>>
let scene: Scene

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

const checkEvent = (
  id: string,
  seconds: number,
  run: string,
  status: 'passed' | 'failed'
): TrajectoryEvent =>
  event(id, seconds, { type: 'check', check: 'unit', status, evidence: [] }, run)

function traceRecord(
  run: string,
  sessionId: string,
  kind: 'present-failed' | 'absent-passed' | 'absent-failed'
) {
  const launch = event(
    `${run}-launch`,
    0,
    {
      type: 'launch',
      agent: 'pi-bolt',
      model: { provider: 'test', id: 'model-a' },
      origin: { kind: 'new' }
    },
    run
  )
  const events =
    kind === 'present-failed'
      ? [
          launch,
          checkEvent(`${run}-c1`, 10, run, 'failed'),
          checkEvent(`${run}-c2`, 20, run, 'failed'),
          checkEvent(`${run}-c3`, 30, run, 'failed')
        ]
      : [
          launch,
          checkEvent(`${run}-c1`, 10, run, 'passed'),
          ...(kind === 'absent-failed' ? [checkEvent(`${run}-c2`, 20, run, 'failed')] : [])
        ]
  const facts = deriveTraceAttemptFacts(events, 'attempt-1', run)
  return {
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
}

function seedTraces(): void {
  const store = new WorkEvidenceStore(scene.db, PROJECT)
  const joined = traceRecord('tracejoin-1', 'session-tracejoin-1', 'present-failed')
  const records = [
    joined,
    ...Array.from({ length: 11 }, (_, index) =>
      traceRecord(`trace-${index}`, `session-trace-${index}`, 'present-failed')
    ),
    ...Array.from({ length: 40 }, (_, index) =>
      traceRecord(
        `trace-clean-${index}`,
        `session-trace-clean-${index}`,
        index < 2 ? 'absent-failed' : 'absent-passed'
      )
    )
  ]
  for (const record of records) {
    store.save(record, canonicalDigest('work-record', record), 0)
  }
  const base = fixtureStage()
  const session = base.sessions[0]
  if (session === undefined) {
    throw new Error('stage_session_missing')
  }
  scene.db.db
    .prepare(
      'INSERT INTO observed_stages(project_key, run_id, ordinal, stage_id, stage_json) VALUES (?, ?, 0, ?, ?)'
    )
    .run(
      PROJECT,
      'run-missed-0',
      'build',
      JSON.stringify(fixtureStage({ sessions: [{ ...session, sessionId: 'session-tracejoin-1' }] }))
    )
}

function analyzedSnapshot() {
  const entries = catalogEntries(scene.records, PROJECT, analysisCatalog)
  const last = entries.at(-1)
  const state =
    last === undefined
      ? null
      : scene.records.state({ projectKey: PROJECT, kind: ANALYSIS_KIND, stateId: last.id })
  if (state === null || state.documentDigest === null) {
    throw new Error('analysis_snapshot_missing')
  }
  const plan = analysisPlanSchema.parse(
    scene.records.document(PROJECT, ANALYSIS_PLAN_DOCUMENT, state.documentDigest)
  )
  return analysisSnapshotSchema.parse(
    scene.records.document(PROJECT, SNAPSHOT_DOCUMENT, plan.snapshotDigest)
  )
}

async function analyzeAndFind(): Promise<string> {
  expect(
    await scene.run('proposals.act', { action: 'analyze', from: 0, to: 3_600_000 })
  ).toMatchObject({
    ok: true,
    progress: 'finished'
  })
  const found = z
    .object({
      value: z.object({
        items: z.array(z.object({ id: z.string(), pattern: z.object({ id: z.string() }) }))
      })
    })
    .parse(await scene.tool('evaluations_findings', { status: 'supported' }))
  const finding = found.value.items.find(({ pattern }) => pattern.id === 'repeated-failure')
  if (finding === undefined) {
    throw new Error('pipeline_finding_missing')
  }
  return finding.id
}

async function draft(findingId: string, operationId: string) {
  return z
    .object({
      ok: z.boolean(),
      kind: z.string().optional(),
      proposalId: z.string().optional(),
      reasons: z.array(z.object({ code: z.string() })).optional()
    })
    .parse(
      await scene.run('proposals.act', {
        action: 'draft',
        operationId,
        findingId,
        spendLimitMicros: 100_000,
        attemptCostMicros: 1_000,
        environment: 'ci',
        providers: 'test',
        until: '2027-01-01'
      })
    )
}

beforeEach(async () => {
  scene = await openImprovements()
})

afterEach(() => {
  scene.db.close()
})

function historicalCase(family: string, run: string): EvaluationCase {
  const base = smallCase(family, 'defect')
  return {
    ...base,
    facts: {
      ...base.facts,
      title: `${family} from ${run}`,
      provenance: {
        origin: 'historical',
        sources: [{ kind: 'run', id: run, digest: null }],
        confirmation: { method: 'reproduction', detail: 'seeded run' },
        notes: null
      }
    }
  }
}

function admitCase(value: EvaluationCase): void {
  const added = scene.datasets.cases.add(value, { by: 'owner' })
  scene.datasets.cases.saveChecks(
    added.caseKey,
    added.revision,
    [{ part: 'base', passed: true, detail: 'rebuilt' }],
    'owner'
  )
  scene.datasets.cases.review(added.caseKey, added.revision, 'admitted', 'owner', 'Read it.')
}

function seedLineage(): void {
  seedTraces()
  const store = new WorkEvidenceStore(scene.db, PROJECT)
  for (const run of ['canary-1', 'approved-1']) {
    const record = traceRecord(run, `session-${run}`, 'present-failed')
    store.save(record, canonicalDigest('work-record', record), 0)
  }
  admitCase(historicalCase('canarycase', 'canary-1'))
  admitCase(historicalCase('approvedcase', 'approved-1'))
  const assignment: Record<string, 'development' | 'holdout'> = {}
  for (let index = 0; index < 24; index += 1) {
    assignment[`family-${index}`] = 'development'
  }
  assignment['canarycase'] = 'holdout'
  assignment['approvedcase'] = 'development'
  scene.datasets.partitions.freeze(assignment, 'owner')
}

function traceEvidenceId(run: string): string {
  return `trace_evidence_${canonicalDigest('trace-evidence', [
    PROJECT,
    `chat:session-${run}`,
    'attempt-1'
  ]).slice(0, 40)}`
}

describe('analyze then draft through the panel commands', () => {
  it('merges the joined trace into the pipeline attempt and drafts one trial', async () => {
    seedTraces()
    const findingId = await analyzeAndFind()
    const snapshot = analyzedSnapshot()
    const joined = snapshot.observations.find(({ runId }) => runId === 'run-missed-0')
    expect(
      joined?.signals.some(
        ({ pattern, presence }) =>
          pattern.id === TRACE_REPEATED_FAILURE.id && presence === 'present'
      )
    ).toBe(true)
    expect(snapshot.observations.some(({ runId }) => runId.includes('tracejoin-1'))).toBe(false)

    const answer = await draft(findingId, 'cmd-op-1')
    expect(answer).toMatchObject({ ok: true, kind: 'new' })
    if (answer.proposalId === undefined) {
      throw new Error('draft_proposal_missing')
    }
    const stored = loadProposal(scene.records, proposalKey(PROJECT, answer.proposalId))
    expect(stored?.proposal).toMatchObject({
      status: 'draft',
      cohort: { taskClass: 'review', risk: 'low' }
    })
    expect(stored?.proposal.trialIdentity).not.toBeNull()
    expect(stored?.proposal.sources).toHaveLength(1)
    expect(stored?.proposal.sources[0]?.state).toBe('current')
  })

  it('refuses the trace evidence as current after expiry', async () => {
    seedTraces()
    const findingId = await analyzeAndFind()
    expireTraces(scene.db, 3_600_001)
    const answer = await draft(findingId, 'cmd-op-2')
    if (answer.proposalId === undefined) {
      expect(answer.ok).toBe(false)
      return
    }
    const stored = loadProposal(scene.records, proposalKey(PROJECT, answer.proposalId))
    expect(stored?.proposal.sources[0]?.state).toBe('stale')
    expect(answer.reasons?.map(({ code }) => code)).toContain('evidence_stale')
  })

  it('hides a dropped collection from the analyzed snapshot', async () => {
    seedTraces()
    new WorkEvidenceStore(scene.db, PROJECT).dropCollections(['collection-tracejoin-1'])
    await analyzeAndFind()
    const snapshot = analyzedSnapshot()
    const joined = snapshot.observations.find(({ runId }) => runId === 'run-missed-0')
    expect(joined?.signals.some(({ pattern }) => pattern.id === TRACE_REPEATED_FAILURE.id)).toBe(
      false
    )
    expect(snapshot.observations.some(({ runId }) => runId.includes('tracejoin-1'))).toBe(false)
  })

  it('runs the weekly look over the same scoped snapshot, once', async () => {
    seedTraces()
    const weekMs = 7 * 86_400_000
    const now = 12 * weekMs
    setSchedule(scene.records, PROJECT, { on: true, by: { kind: 'user', id: 'owner' } }, 0)
    const observe = () => scopedSnapshot(scene.db, PROJECT, now)
    startWeekly(scene.records, PROJECT, observe, now)
    startWeekly(scene.records, PROJECT, observe, now)
    const scheduled = catalogEntries(scene.records, PROJECT, analysisCatalog).filter(
      ({ trigger }) => trigger === 'scheduled'
    )
    expect(scheduled).toHaveLength(1)
    for (const { stateId } of scene.records.openStates(PROJECT, ANALYSIS_KIND)) {
      advanceAnalysis(
        scene.records,
        { projectKey: PROJECT, kind: ANALYSIS_KIND, stateId },
        {
          now: () => now,
          deadline: now + 60_000
        }
      )
    }
    const snapshot = analyzedSnapshot()
    const joined = snapshot.observations.find(({ runId }) => runId === 'run-missed-0')
    expect(
      joined?.signals.some(
        ({ pattern, presence }) =>
          pattern.id === TRACE_REPEATED_FAILURE.id && presence === 'present'
      )
    ).toBe(true)
    expect(snapshot.observations.some(({ runId }) => runId.includes('tracejoin-1'))).toBe(false)
  })

  it('withholds the canary at manual, scheduled and agent paths while approved sources count', async () => {
    seedLineage()
    const canaryEvidence = traceEvidenceId('canary-1')
    const approvedEvidence = traceEvidenceId('approved-1')
    const expectClean = (snapshot: AnalysisSnapshot) => {
      expect(snapshot.observations.some(({ evidence }) => evidence.id === canaryEvidence)).toBe(
        false
      )
      expect(snapshot.observations.some(({ evidence }) => evidence.id === approvedEvidence)).toBe(
        true
      )
      expect(snapshot.sources.find(({ id }) => id === 'pi-bolt.traces')?.coverage).toBe('partial')
    }
    const weekMs = 7 * 86_400_000
    const now = 12 * weekMs
    setSchedule(scene.records, PROJECT, { on: true, by: { kind: 'user', id: 'owner' } }, 0)
    startWeekly(
      scene.records,
      PROJECT,
      () => scopedSnapshot(scene.db, PROJECT, now, lineageIdsFor(scene.datasets)),
      now
    )
    for (const { stateId } of scene.records.openStates(PROJECT, ANALYSIS_KIND)) {
      advanceAnalysis(
        scene.records,
        { projectKey: PROJECT, kind: ANALYSIS_KIND, stateId },
        {
          now: () => now,
          deadline: now + 60_000
        }
      )
    }
    expectClean(analyzedSnapshot())
    const findingId = await analyzeAndFind()
    expectClean(analyzedSnapshot())
    const idea = ideaFor('repeated-failure', {
      spendLimitMicros: 100_000,
      attemptCostMicros: 1_000,
      environment: 'ci',
      providers: 'test',
      until: '2027-01-01'
    })
    if (idea === null) {
      throw new Error('idea_missing')
    }
    const drafted = z
      .object({
        ok: z.boolean(),
        value: z.object({ ok: z.boolean(), proposalId: z.string().optional() }).optional()
      })
      .parse(
        await scene.tool('evaluations_draft', {
          operationId: 'canary-agent-op',
          findingId,
          ...idea
        })
      )
    expect(drafted).toMatchObject({ ok: true, value: { ok: true } })
    if (drafted.value?.proposalId === undefined) {
      throw new Error('agent_draft_missing')
    }
    const stored = loadProposal(scene.records, proposalKey(PROJECT, drafted.value.proposalId))
    expect(stored?.proposal.sources[0]?.evidenceIds).not.toContain(canaryEvidence)
    expect(stored?.proposal.sources[0]?.state).toBe('current')
  })

  it('stales a draft when its evidence is hidden after the analysis', async () => {
    seedTraces()
    const findingId = await analyzeAndFind()
    admitCase(historicalCase('latedanger', 'run-missed-2'))
    const assignment: Record<string, 'development' | 'holdout'> = {}
    for (let index = 0; index < 24; index += 1) {
      assignment[`family-${index}`] = 'development'
    }
    assignment['latedanger'] = 'holdout'
    scene.datasets.partitions.freeze(assignment, 'owner')
    const answer = await draft(findingId, 'late-hide-op')
    if (answer.proposalId === undefined) {
      expect(answer.ok).toBe(false)
      return
    }
    const stored = loadProposal(scene.records, proposalKey(PROJECT, answer.proposalId))
    expect(stored?.proposal.sources[0]?.state).toBe('stale')
    expect(answer.reasons?.map(({ code }) => code)).toContain('evidence_stale')
  })
})
