import type { Context } from '@quirky/plugin-sdk'
import { z } from 'zod'
import type {
  ProviderEvent,
  ProviderRun,
  ProviderStage,
  RunCorrelation
} from '../pipeline-run-client'

const query = z.object({
  runId: z.string().optional(),
  record: z.string().optional(),
  correlation: z.boolean().optional(),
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
    commit: string | null
    at: string
    findings?: string[]
    relayed?: boolean
    stageId?: string
    attempt?: number
    round?: number
    /** The stage session that gave the verdict, which says which agent it was. */
    sessionId?: string
    revision?: string
    criteria?: string[]
    /** The requirement its findings are about. */
    criterion?: string
    repairs?: string[]
    /** Null when Pipelines couldn't tell. */
    elapsedMs?: number | null
  }[]
  /** Findings that a later review left out, by name. */
  dismissed?: string[]
  /** The tests that a pipeline stage ran. */
  checks?: {
    outcome: 'passed' | 'failed' | 'timed-out'
    commit: string | null
    at: string
    repairs?: string[]
  }[]
  launches?: { attemptKey: string; sessionId: string; chargeId: string; at: string }[]
  correlation?: RunCorrelation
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

const artifact = (id: string, kind: string) => ({
  id,
  kind,
  audience: 'audit',
  digest: null,
  bytes: null,
  redacted: null
})
const orUnknown = <T>(value: T | null | undefined, reason: string) => value ?? { unknown: reason }

function reviewRecords(runId: string, { reviews = [] }: FixtureEvidence) {
  return reviews.map((review, index) => ({
    record: 'review',
    key: `rev_${runId}_${index}`,
    at: review.at,
    stageId: review.stageId ?? 'review',
    attempt: review.attempt ?? index + 1,
    round: review.round ?? index,
    member: MEMBER,
    detector: {
      id: `${review.stageId ?? 'review'}:reviewer`,
      revision: review.revision ?? null
    },
    criteria: review.criteria ?? [],
    elapsedMs: orUnknown(review.elapsedMs === undefined ? 1000 : review.elapsedMs, 'clock_moved'),
    retryOf: null,
    repairs: review.repairs ?? [],
    chargeIds: [],
    outcome: review.outcome,
    sessionId: review.sessionId ?? `reviewer-${index}`,
    relayed: review.relayed ?? false,
    independence: 'checked',
    commit: orUnknown(review.commit, 'commit_not_read'),
    findings: (review.findings ?? []).map((_, place) => `fnd_${runId}_${index}_${place}`),
    summary: artifact(`summary-${runId}-${index}`, 'review-summary')
  }))
}

function findingRecords(runId: string, { reviews = [] }: FixtureEvidence) {
  return reviews.flatMap((review, index) =>
    (review.findings ?? []).map((name, place) => ({
      record: 'finding',
      key: `fnd_${runId}_${index}_${place}`,
      at: review.at,
      stageId: review.stageId ?? 'review',
      attempt: review.attempt ?? index + 1,
      round: review.round ?? index,
      member: MEMBER,
      review: `rev_${runId}_${index}`,
      findingId: name,
      criterion: review.criterion ?? null,
      commit: orUnknown(review.commit, 'commit_not_read'),
      firstReported: null,
      detail: artifact(`finding-${runId}-${index}-${place}`, 'finding')
    }))
  )
}

function checkRecords(runId: string, { checks = [] }: FixtureEvidence) {
  return checks.map((check, index) => ({
    record: 'check',
    key: `chk_${runId}_${index}`,
    at: check.at,
    stageId: 'ci',
    attempt: index + 1,
    round: 0,
    member: MEMBER,
    detector: { id: 'ci:tests-pass', revision: null },
    criteria: [],
    elapsedMs: 60_000,
    retryOf: index === 0 ? null : `chk_${runId}_${index - 1}`,
    repairs: check.repairs ?? [],
    chargeIds: [],
    outcome: check.outcome,
    result: {
      version: 1,
      checkId: 'ci:tests-pass',
      member: MEMBER,
      input: check.commit
        ? { kind: 'git-worktree', base: null, head: check.commit, changes: 'clean' }
        : { kind: 'unavailable', reason: 'workspace_not_observed' },
      testDigest: null,
      configDigest: null,
      environment: null,
      requirementRevision: null,
      grant: null,
      attempt: index + 1,
      status: check.outcome === 'timed-out' ? 'unavailable' : check.outcome,
      reason: null,
      observedAt: check.at,
      evidence: []
    },
    commit: orUnknown(check.commit, 'commit_not_read'),
    runnerMs: 45_000,
    review: null,
    output: artifact(`output-${runId}-${index}`, 'check-output')
  }))
}

function resolutionRecords(runId: string, evidence: FixtureEvidence) {
  return findingRecords(runId, evidence)
    .filter(({ findingId }) => evidence.dismissed?.includes(findingId))
    .map(({ key, at, stageId, attempt, round }) => ({
      record: 'resolution',
      key: `res_${key}`,
      at,
      stageId,
      attempt,
      round,
      member: MEMBER,
      finding: key,
      outcome: 'not-repeated',
      by: 'a-later-review'
    }))
}

function launchRecords(runId: string, { launches = [] }: FixtureEvidence) {
  return launches.map(({ attemptKey, sessionId, chargeId, at }) => ({
    record: 'launch',
    key: `lch_${runId}_${sessionId}`,
    at,
    stageId: 'build',
    attempt: 1,
    round: 0,
    member: MEMBER,
    attemptKey,
    outcome: 'started',
    reason: null,
    sessionId,
    model: 'example-model',
    chargeId
  }))
}

function evidenceAnswer(
  runId: string,
  record: string | undefined,
  evidence: FixtureEvidence,
  correlation?: boolean
) {
  const kinds: Record<string, (id: string, from: FixtureEvidence) => { record: string }[]> = {
    review: reviewRecords,
    finding: findingRecords,
    check: checkRecords,
    resolution: resolutionRecords,
    launch: launchRecords
  }
  return {
    runId,
    records: kinds[record ?? '']?.(runId, evidence) ?? [],
    cursor: null,
    ...(correlation && evidence.correlation ? { correlation: evidence.correlation } : {})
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
    const { cursor, limit, runId, record, correlation } = query.parse(input)
    // The host answers for a version Pipelines doesn't have; Pipelines never sees the request.
    if (!this.unavailable && version > (name === 'runs.changes' ? 1 : this.runsVersion)) {
      return { available: false, reason: 'incompatible' }
    }
    this.requests.push({ projectKey, name, cursor })
    this.onRequest({ projectKey, name })
    if (this.unavailable) {
      return { available: false, reason: this.unavailable }
    }
    return {
      available: true,
      result: this.answer(projectKey, name, { cursor, limit, runId, record, correlation })
    }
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
          : evidenceAnswer(entry.run.runId, input.record, evidence, input.correlation)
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
