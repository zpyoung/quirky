import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type { ProviderEvent, ProviderRun, ProviderStage } from '../pipeline-run-client'

const query = z.object({
  runId: z.string().optional(),
  cursor: z.string().optional(),
  limit: z.number().default(50)
})

export const unavailableCost = { currency: null, micros: null, quality: 'unavailable' as const }

export function fixtureRun(runId: string, changes: Partial<ProviderRun> = {}): ProviderRun {
  return {
    runId,
    scopeId: `ws-${runId}`,
    pipelineId: 'feature',
    pipelineName: 'Feature',
    oneOff: false,
    status: 'running',
    currentStageId: 'build',
    definition: { kind: 'snapshot', id: 'feature', revision: 1, digest: 'a'.repeat(64) },
    revision: 1,
    startedAt: '2026-08-01T10:00:00.000Z',
    updatedAt: '2026-08-01T10:00:00.000Z',
    finishedAt: null,
    archivedAt: null,
    coverage: 'complete',
    cost: unavailableCost,
    ...changes
  }
}

export function fixtureStage(changes: Partial<ProviderStage> = {}): ProviderStage {
  return {
    stageId: 'build',
    name: 'Build',
    status: 'passed',
    attempts: 2,
    round: 1,
    openedAt: '2026-08-01T10:00:00.000Z',
    finishedAt: '2026-08-01T10:20:00.000Z',
    cost: unavailableCost,
    gates: ['verified'],
    moreGates: false,
    checks: [
      {
        memberKey: 'worktree:app',
        outcome: 'verified',
        attempt: 2,
        round: 1,
        at: '2026-08-01T10:20:00.000Z',
        diagnostic: ''
      }
    ],
    sessions: [
      {
        sessionId: 'session-1',
        memberKey: null,
        role: 'work',
        attempt: 1,
        round: 0,
        agent: 'example-agent',
        model: 'example-model',
        startedAt: '2026-08-01T10:00:00.000Z',
        endedAt: '2026-08-01T10:15:00.000Z',
        outcome: 'completed',
        cost: unavailableCost
      }
    ],
    decisions: [],
    ...changes
  }
}

/** What version 2 adds to a run: the issue it was started for, its pull request and its reviews. */
export type FixtureEvidence = {
  tracker?: { namespace: string; id: string; uid: string | null }
  finalCommit?: string
  pullRequest?: { provider: 'github' | 'gitlab'; repo: string; number: number }
  reviews?: {
    outcome: 'passed' | 'failed'
    commit: string
    at: string
    findings?: string[]
    relayed?: boolean
  }[]
}

type ProjectHistory = {
  runs: Map<string, { run: ProviderRun; stages: ProviderStage[] }>
  events: ProviderEvent[]
}

const MEMBER = { key: 'worktree:app', host: 'local' }

function snapshotAnswer({ run }: { run: ProviderRun }, evidence: FixtureEvidence) {
  const { definition } = run
  return {
    runId: run.runId,
    snapshot: {
      capturedAt: run.startedAt,
      lineage: {
        purpose: run.purpose ?? null,
        parentRunId: run.parentRunId ?? null,
        parentAttempt: run.parentAttempt ?? null
      },
      brief: null,
      acceptanceCriteria: null,
      tracker: evidence.tracker ? { ...evidence.tracker, kind: 'issue' } : null,
      definition: {
        id: definition.id,
        revision: definition.revision,
        digest: definition.digest,
        artifact: {
          id: `definition-${run.runId}`,
          kind: 'definition',
          audience: 'audit',
          digest: definition.digest,
          bytes: 1,
          redacted: false
        }
      },
      members: [
        {
          ...MEMBER,
          kind: 'git',
          repoId: 'repo-app',
          ownership: 'owned',
          remote: false,
          baseCommit: { unknown: 'workspace_not_observed' }
        }
      ],
      requirements: null,
      mechanism: null
    },
    members: [
      {
        key: MEMBER.key,
        finalCommit: evidence.finalCommit ?? { unknown: 'workspace_not_observed' },
        review: evidence.pullRequest ?? null
      }
    ],
    replay: { exact: true, missing: [] }
  }
}

function reviewAnswer(runId: string, { reviews = [] }: FixtureEvidence) {
  return {
    runId,
    records: reviews.map((review, index) => ({
      record: 'review',
      key: `rev_${runId}_${index}`,
      at: review.at,
      stageId: 'review',
      attempt: index + 1,
      round: index,
      member: MEMBER,
      detector: { id: 'reviewer', revision: null },
      criteria: [],
      elapsedMs: 1000,
      retryOf: null,
      repairs: [],
      chargeIds: [],
      outcome: review.outcome,
      sessionId: `reviewer-${index}`,
      relayed: review.relayed ?? false,
      independence: 'checked',
      commit: review.commit,
      findings: review.findings ?? [],
      summary: {
        id: `summary-${runId}-${index}`,
        kind: 'review-summary',
        audience: 'audit',
        digest: null,
        bytes: null,
        redacted: null
      }
    })),
    cursor: null
  }
}

/** Answers `runs.*` the way Pipelines does: same order, positions and end-of-feed null. */
export class RunHistoryFixture {
  private readonly projects = new Map<string, ProjectHistory>()
  readonly requests: { projectKey: string; name: string; cursor: string | undefined }[] = []
  /** The newest version of `runs.list` and `runs.get` this Pipelines has. */
  runsVersion: 1 | 2 = 1
  /** Runs before each answer, so a test can change history or fail while a request is in flight. */
  onRequest: (request: { projectKey: string; name: string }) => void = () => {}
  unavailable: 'not_enabled' | 'incompatible' | null = null
  /** By run ID. Only version 2 answers with it. */
  readonly evidence = new Map<string, FixtureEvidence>()

  history(projectKey: string): ProjectHistory {
    const known = this.projects.get(projectKey)
    if (known) {
      return known
    }
    const created: ProjectHistory = { runs: new Map(), events: [] }
    this.projects.set(projectKey, created)
    return created
  }

  commit(projectKey: string, run: ProviderRun, stages: ProviderStage[] = [fixtureStage()]): void {
    const { runs, events } = this.history(projectKey)
    runs.set(run.runId, { run, stages })
    const eventId = `event-${events.length + 1}`
    events.push({
      eventId,
      cursor: eventId,
      runId: run.runId,
      revision: run.revision,
      status: run.status,
      at: run.updatedAt
    })
  }

  /** Late usage changes the cost only: no event, no revision and no new update time. */
  chargeLate(projectKey: string, runId: string, cost: ProviderRun['cost']): void {
    const { runs } = this.history(projectKey)
    const entry = runs.get(runId)
    if (!entry) {
      throw new Error(`No fixture run ${runId}`)
    }
    runs.set(runId, { run: { ...entry.run, cost }, stages: entry.stages })
  }

  readonly send: Context['requests']['send'] = async ({ projectKey, name, version, input }) => {
    const { cursor, limit, runId } = query.parse(input)
    // The host answers for a version Pipelines doesn't have; Pipelines never sees the request.
    if (!this.unavailable && version > (name === 'runs.changes' ? 1 : this.runsVersion)) {
      return { available: false, reason: 'incompatible' }
    }
    this.requests.push({ projectKey, name, cursor })
    this.onRequest({ projectKey, name })
    if (this.unavailable) {
      return { available: false, reason: this.unavailable }
    }
    return { available: true, result: this.answer(projectKey, name, { cursor, limit, runId }) }
  }

  private answer(projectKey: string, name: string, input: z.infer<typeof query>) {
    const { runs, events } = this.history(projectKey)
    if (name === 'runs.get' || name === 'runs.snapshot' || name === 'runs.evidence') {
      const entry = runs.get(input.runId ?? '')
      if (!entry) {
        throw new Error('not_found')
      }
      const evidence = this.evidence.get(entry.run.runId) ?? {}
      return name === 'runs.get'
        ? { ...entry, cursor: null }
        : name === 'runs.snapshot'
          ? snapshotAnswer(entry, evidence)
          : reviewAnswer(entry.run.runId, evidence)
    }
    if (name === 'runs.changes') {
      const position = events.findIndex(({ cursor }) => cursor === input.cursor)
      if (input.cursor !== undefined && position === -1) {
        throw new Error('cursor_expired')
      }
      const page = events.slice(position + 1, position + 1 + input.limit)
      const more = position + 1 + page.length < events.length
      return { events: page, cursor: more ? (page.at(-1)?.cursor ?? null) : null }
    }
    const listed = [...runs.values()]
      .map(({ run }) => run)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.runId.localeCompare(a.runId))
    const offset = listed.findIndex((run) => run.runId === input.cursor) + 1
    const page = listed.slice(offset, offset + input.limit)
    const more = offset + page.length < listed.length
    return {
      runs: page,
      cursor: more ? (page.at(-1)?.runId ?? null) : null,
      coverage: page.some(({ coverage }) => coverage === 'partial') ? 'partial' : 'complete'
    }
  }
}
