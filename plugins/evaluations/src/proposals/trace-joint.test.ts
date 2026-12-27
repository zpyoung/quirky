import { deriveTraceAttemptFacts } from '@quirky/plugin-sdk/trace-patterns'
import type { Context } from '@quirky/plugin-sdk'
import type { TrajectoryBody, TrajectoryEvent } from '@quirky/plugin-sdk/trajectory'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatasetFixture, smallCase } from '../contracts/dataset-fixture'
import { recordedStore } from '../experiments/attempt-recording'
import { advanceAnalysis, startAnalysis } from './analysis-run'
import type { AnalysisSettings } from './analysis-record'
import { ideaFor, TEMPLATE_AUTHOR } from './change-idea'
import { draftFromFinding } from './draft-host'
import { REPEATED_FAILURE } from './pattern-detectors'
import { listFindings } from './proposal-agent-views'
import {
  digest,
  harmfulRuns,
  PARENT,
  PARENT_ARTIFACT,
  snapshotOf,
  TASK_SUCCESS
} from './proposal-fixtures'
import { loadProposal, proposalKey } from './proposal-store'
import {
  mergeAnalysisSnapshots,
  traceObservationsFromRecords,
  TRACE_REPEATED_FAILURE
} from './trace-observations'
import type { HeldRecord } from '../work-evidence/work-evidence-store'
import type { AnalysisSnapshot } from './run-observation'

const PROJECT = 'project:shop'
const BASE = Date.UTC(2026, 0, 1, 10, 0, 0)
const TRACE_AS_OF = BASE + 3_600_000
const COHORT = { projectKey: PROJECT, taskClass: 'review', risk: 'low' }
const SETTINGS: AnalysisSettings = {
  groupBy: ['project', 'taskClass', 'risk', 'inputRevision'],
  contrasts: [{ kind: 'presence' }],
  metrics: [TASK_SUCCESS],
  minimumTasks: 10,
  minimumCoverage: 0.8,
  confidence: 0.95,
  confounderShareGap: 0.2
}
const REVISED = {
  ...PARENT.configuration,
  definition: { id: 'feature', revision: 2, digest: digest('8') }
}

function event(id: string, seconds: number, body: TrajectoryBody, run: string): TrajectoryEvent {
  // SAFETY: envelope and body are disjoint by construction; only their intersection typechecks.
  return {
    version: 1,
    id,
    revision: 1,
    source: { id: 'log-1', epoch: 'epoch-1', sequence: 1 },
    observedAt: new Date(BASE + seconds * 1000).toISOString(),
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
  kind: 'present-failed' | 'absent-passed' | 'absent-failed'
): HeldRecord {
  const events =
    kind === 'present-failed'
      ? [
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
          checkEvent(`${run}-c1`, 10, run, 'failed'),
          checkEvent(`${run}-c2`, 20, run, 'failed'),
          checkEvent(`${run}-c3`, 30, run, 'failed')
        ]
      : [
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
          checkEvent(`${run}-c1`, 10, run, 'passed'),
          ...(kind === 'absent-failed' ? [checkEvent(`${run}-c2`, 20, run, 'failed')] : [])
        ]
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
          retainUntil: TRACE_AS_OF + 86_400_000,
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

let fixture: Awaited<ReturnType<typeof openDatasetFixture>>

beforeEach(async () => {
  fixture = await openDatasetFixture()
  const families = Array.from({ length: 24 }, (_, index) => `family-${index}`)
  families.forEach((family) => fixture.admit(smallCase(family, 'defect')))
  fixture.admit(smallCase(families[0], 'clean-control'))
  fixture.partitions.freeze(
    Object.fromEntries(families.map((family) => [family, 'development'] as const)),
    'owner'
  )
})

afterEach(() => {
  fixture.db.close()
})

function context(): Context {
  const { definition } = PARENT.configuration
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these commands need only these host capabilities.
  return {
    invocation: { kind: 'desktop', subject: 'owner', projectKeys: [PROJECT] },
    secrets: fixture.secrets,
    requests: {
      send: async () => ({
        available: true,
        result: { definition: { ...definition, definition: PARENT_ARTIFACT } }
      })
    }
  } as unknown as Context
}

function pipelineSnapshot(
  pattern: typeof REPEATED_FAILURE | typeof TRACE_REPEATED_FAILURE
): AnalysisSnapshot {
  return snapshotOf(
    harmfulRuns().map((run) => ({
      ...run,
      cohort: COHORT,
      signals: run.signals.map((signal) => ({ ...signal, pattern }))
    }))
  )
}

function traceSnapshot(revised = false): AnalysisSnapshot {
  const records = [
    ...Array.from({ length: 12 }, (_, index) => traceRecord(`missed-${index}`, 'present-failed')),
    ...Array.from({ length: 40 }, (_, index) =>
      traceRecord(`clean-${index}`, index < 2 ? 'absent-failed' : 'absent-passed')
    )
  ]
  return traceObservationsFromRecords(records, {
    projectKey: PROJECT,
    asOf: TRACE_AS_OF,
    cohortOf: (sessionId) => ({
      cohort: COHORT,
      familyId: `family-${(sessionId ?? '').replace('session-', '')}`,
      inputRevision: revised ? REVISED : PARENT.configuration
    })
  }).snapshot
}

async function analyze(snapshot: AnalysisSnapshot, patternId: string, to: number): Promise<string> {
  const store = recordedStore(fixture)
  const started = startAnalysis(
    store.records,
    {
      projectKey: PROJECT,
      trigger: 'manual',
      schedule: { enabled: false },
      requestedBy: { kind: 'user', id: 'owner' },
      window: { from: 0, to },
      patterns: [
        patternId === TRACE_REPEATED_FAILURE.id ? TRACE_REPEATED_FAILURE : REPEATED_FAILURE
      ],
      settings: SETTINGS,
      budget: { limitMicros: 1, remainingMicros: 1, remainingIsUpperBound: false }
    },
    snapshot,
    to
  )
  if (!started.ok) {
    throw new Error(`analysis_refused:${started.reasons.map(({ code }) => code).join(',')}`)
  }
  let progress = advanceAnalysis(store.records, started.key, {
    now: () => to,
    deadline: to + 60_000
  })
  while (progress === 'waiting') {
    progress = advanceAnalysis(store.records, started.key, { now: () => to, deadline: to + 60_000 })
  }
  const page = listFindings(store.records, PROJECT, { status: 'supported' })
  const [finding] = page.items
  if (finding === undefined) {
    throw new Error('no_supported_finding')
  }
  return finding.id
}

function ideaForPattern(patternId: string) {
  const idea = ideaFor(patternId, {
    spendLimitMicros: 100_000,
    environment: 'ci',
    providers: 'test',
    attemptCostMicros: 1_000,
    until: '2027-01-01'
  })
  if (idea === null) {
    throw new Error(`idea_missing:${patternId}`)
  }
  return idea
}

async function draft(
  findingId: string,
  patternId: string,
  operationId: string,
  observed: AnalysisSnapshot
) {
  const store = recordedStore(fixture)
  return draftFromFinding(
    context(),
    store,
    { operationId, findingId, idea: ideaForPattern(patternId) },
    { proposer: TEMPLATE_AUTHOR, observed }
  )
}

function proposalOf(proposalId: string) {
  const store = recordedStore(fixture)
  const stored = loadProposal(store.records, proposalKey(PROJECT, proposalId))
  if (stored === null) {
    throw new Error('proposal_missing')
  }
  return stored.proposal
}

describe('joint failed-run and trajectory improvement', () => {
  it('drafts one proposal whose evidence carries both provenances', async () => {
    const merged = mergeAnalysisSnapshots(pipelineSnapshot(TRACE_REPEATED_FAILURE), traceSnapshot())
    const findingId = await analyze(merged, TRACE_REPEATED_FAILURE.id, TRACE_AS_OF)
    const answer = await draft(findingId, TRACE_REPEATED_FAILURE.id, 'joint-op-1', merged)
    expect(answer).toMatchObject({ ok: true, kind: 'new' })
    if (!answer.ok) {
      throw new Error('draft_refused')
    }
    const proposal = proposalOf(answer.proposalId)
    expect(proposal.status).toBe('draft')
    expect(proposal.trialIdentity).not.toBeNull()
    expect(proposal.sources).toHaveLength(1)
    const bases = proposal.sources[0]?.runBases ?? []
    expect(bases.some(({ observationId }) => observationId.startsWith('trace_observation_'))).toBe(
      true
    )
    expect(bases.some(({ observationId }) => observationId.startsWith('observation-'))).toBe(true)
    expect(proposal.sources[0]?.origin).toBe('trace-analysis')
  })

  it('merges the same suggestion from a failed run and a trajectory into one trial', async () => {
    const pipeline = pipelineSnapshot(REPEATED_FAILURE)
    const pipelineFinding = await analyze(pipeline, REPEATED_FAILURE.id, 10_000)
    const first = await draft(pipelineFinding, REPEATED_FAILURE.id, 'joint-op-2', pipeline)
    expect(first).toMatchObject({ ok: true, kind: 'new' })
    if (!first.ok) {
      throw new Error('draft_refused')
    }
    const traces = traceSnapshot()
    const traceFinding = await analyze(traces, TRACE_REPEATED_FAILURE.id, TRACE_AS_OF)
    const second = await draft(traceFinding, TRACE_REPEATED_FAILURE.id, 'joint-op-3', traces)
    expect(second).toMatchObject({ ok: true, kind: 'merged', proposalId: first.proposalId })

    const proposal = proposalOf(first.proposalId)
    expect(proposal.status).toBe('draft')
    expect(proposal.sources.map(({ origin }) => origin).sort()).toEqual([
      'run-analysis',
      'trace-analysis'
    ])
    expect(proposal.sources.every(({ state }) => state === 'current')).toBe(true)

    const revised = traceSnapshot(true)
    const revisedFinding = await analyze(revised, TRACE_REPEATED_FAILURE.id, TRACE_AS_OF)
    const third = await draft(revisedFinding, TRACE_REPEATED_FAILURE.id, 'joint-op-4', revised)
    // The gate refuses evidence from another parent revision outright instead of pooling it:
    // the incompatible revision stays entirely separate from the one current trial.
    expect(third).toMatchObject({ ok: false, kind: 'observation' })
    expect(third.ok === false && third.reasons.map(({ code }) => code)).toContain(
      'evidence_from_other_revision'
    )
    const mergedProposal = proposalOf(first.proposalId)
    expect(mergedProposal.trialIdentity).toBe(proposal.trialIdentity)
    expect(mergedProposal.sources).toHaveLength(2)
    expect(mergedProposal.sources.every(({ state }) => state === 'current')).toBe(true)
    expect(mergedProposal.status).toBe('draft')
  })
})
