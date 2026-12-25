import { createHash } from 'node:crypto'
import type { AgentUsageSample } from '@quirky/plugin-sdk'
import type { RunHistoryStore } from '../../../../../plugins/pipelines/src/history/run-history'
import { seededRandom } from './seeded-random.ts'

export type StageSnapshot = Parameters<RunHistoryStore['upsertStageHistory']>[2]

export type StageCommit = {
  kind: 'stage'
  projectKey: string
  runId: string
  revision: number
  status: 'running' | 'completed'
  currentStageId: string | null
  updatedAt: string
  finishedAt: string | null
  stages: StageSnapshot[]
}

export type UsageCommit = {
  kind: 'usage'
  projectKey: string
  runId: string
  sample: AgentUsageSample
}

export type ObserverFault =
  | { kind: 'drop'; observerId: string }
  | { kind: 'reconnect'; observerId: string }
  | { kind: 'revoke'; observerId: string }
  | { kind: 'expire-cursors'; projectKey: string }

export type TimelineEntry = { at: number; event: StageCommit | UsageCommit | ObserverFault }

export type SeedRun = {
  projectKey: string
  runId: string
  scopeId: string
  pipelineName: string
  startedAt: string
  stages: StageSnapshot[]
  sample: AgentUsageSample
}

/** Tallied by the generator, so the store's own rollup is checked against something else. */
export type ExpectedRun = {
  status: 'running' | 'completed'
  revision: number
  currentStageId: string | null
  updatedAt: string
  costMicros: string
}

export type RunHistoryWorkload = {
  seed: number
  runs: number
  seedRuns: SeedRun[]
  timeline: TimelineEntry[]
  expected: Record<string, Record<string, ExpectedRun>>
}

export const PROJECT_A = 'project:tenant-a'
export const PROJECT_B = 'project:tenant-b'
export const TENANT_MARKERS = { [PROJECT_A]: 'tenant-a', [PROJECT_B]: 'tenant-b' }
export const WORKLOAD_SEED = 129
export const WORKLOAD_SIZES = [10, 100, 1000]
export const SELECTED_RUN = { [PROJECT_A]: 'tenant-a-run-0000', [PROJECT_B]: 'tenant-b-run-0000' }

const STAGE_IDS = ['plan', 'build', 'review', 'ship']
/** When every dataset starts. The virtual clock starts here too. */
export const BASE_TIME = Date.UTC(2026, 0, 5, 9)
const FIRST_BURST_AT = 6000
const BURST_SPACING = 3000
const BURSTS = 8
const LAST_BURST = BURSTS - 1

type SessionTally = { sessionId: string; startedMs: number; revision: number; micros: number }

type RunModel = {
  projectKey: string
  tenant: string
  runId: string
  revision: number
  status: 'running' | 'completed'
  stageIndex: number
  updatedAt: string
  finishedAt: string | null
  stages: StageSnapshot[]
  sessions: SessionTally[]
}

const isoAt = (at: number) => new Date(BASE_TIME + at).toISOString()

function usageSample(run: RunModel, session: SessionTally): AgentUsageSample {
  return {
    sampleId: `${session.sessionId}:usage`,
    cursor: `${session.sessionId}:${session.revision}`,
    sessionId: session.sessionId,
    projectKey: run.projectKey,
    workspaceId: null,
    agent: 'claude',
    model: 'benchmark-model',
    revision: session.revision,
    capturedAt: session.startedMs + 1,
    micros: String(session.micros),
    currency: 'USD',
    quality: 'reported'
  }
}

function openStage(run: RunModel, stage: StageSnapshot, at: number): SessionTally {
  const session = {
    sessionId: `${run.runId}-${stage.stageId}-session`,
    startedMs: BASE_TIME + at,
    revision: 0,
    micros: 0
  }
  stage.status = 'running'
  stage.openedAt = isoAt(at)
  stage.attempts = 1
  stage.sessions = [
    {
      sessionId: session.sessionId,
      memberKey: `${run.tenant}/api`,
      role: 'work',
      attempt: 1,
      round: 1,
      agent: 'claude',
      model: 'benchmark-model',
      startedAt: isoAt(at),
      endedAt: null,
      outcome: 'running'
    }
  ]
  run.sessions.push(session)
  return session
}

function createRun(projectKey: string, tenant: string, index: number, random: () => number) {
  const runId = `${tenant}-run-${String(index).padStart(4, '0')}`
  const run: RunModel = {
    projectKey,
    tenant,
    runId,
    revision: 1,
    status: 'running',
    stageIndex: 0,
    updatedAt: isoAt(0),
    finishedAt: null,
    stages: STAGE_IDS.map((stageId, ordinal) => ({
      stageId,
      ordinal,
      name: `${stageId} for ${tenant}`,
      status: 'pending',
      attempts: 0,
      round: 1,
      openedAt: null,
      finishedAt: null,
      gates: ['checks-pass', 'review-approved'],
      checks: [],
      sessions: [],
      decisions: []
    })),
    sessions: []
  }
  const session = openStage(run, run.stages[0], 0)
  session.revision = 1
  session.micros = 1000 + Math.floor(random() * 50_000)
  return run
}

function changeUsage(run: RunModel, random: () => number): UsageCommit {
  const session = run.sessions[Math.floor(random() * run.sessions.length)]
  // A fifth of the corrections lower a total that was already shown.
  const lowered = session.micros > 2000 && random() < 0.2
  session.micros = lowered
    ? Math.floor(session.micros * 0.75)
    : session.micros + 500 + Math.floor(random() * 25_000)
  session.revision += 1
  return {
    kind: 'usage',
    projectKey: run.projectKey,
    runId: run.runId,
    sample: usageSample(run, session)
  }
}

function recordCheck(run: RunModel, stage: StageSnapshot, at: number, random: () => number): void {
  if (stage.checks.length >= 12) {
    stage.checks = []
    stage.round += 1
  }
  const words = 8 + Math.floor(random() * 40)
  stage.checks.push({
    memberKey: `${run.tenant}/api`,
    outcome: random() < 0.6 ? 'verified' : 'failed',
    attempt: stage.checks.length + 1,
    round: stage.round,
    at: isoAt(at),
    diagnostic: Array.from(
      { length: words },
      () => `${run.tenant}:case-${Math.floor(random() * 900)}`
    ).join(' ')
  })
  stage.attempts += 1
  stage.status = 'checking-gate'
}

function recordDecision(run: RunModel, stage: StageSnapshot, at: number): void {
  stage.decisions = [
    ...stage.decisions.slice(-3),
    {
      id: `${run.runId}-decision-${run.revision}`,
      kind: 'gate-waiver',
      state: 'open',
      by: null,
      at: isoAt(at),
      round: stage.round,
      optionId: null
    }
  ]
  stage.status = 'waiting-on-you'
}

function advanceRun(run: RunModel, at: number, random: () => number): StageCommit {
  const stage = run.stages[run.stageIndex]
  const changed = [stage]
  run.revision += 1
  run.updatedAt = isoAt(at)
  const choice = random()
  if (choice < 0.5) {
    recordCheck(run, stage, at, random)
  } else if (choice < 0.78) {
    recordDecision(run, stage, at)
  } else {
    stage.status = 'done'
    stage.finishedAt = isoAt(at)
    stage.sessions = stage.sessions.map((session) => ({
      ...session,
      endedAt: isoAt(at),
      outcome: 'completed'
    }))
    run.stageIndex += 1
    const next = run.stages[run.stageIndex]
    if (next) {
      openStage(run, next, at)
      changed.push(next)
    } else {
      run.status = 'completed'
      run.finishedAt = isoAt(at)
    }
  }
  return {
    kind: 'stage',
    projectKey: run.projectKey,
    runId: run.runId,
    revision: run.revision,
    status: run.status,
    currentStageId: run.stages[run.stageIndex]?.stageId ?? null,
    updatedAt: run.updatedAt,
    finishedAt: run.finishedAt,
    stages: structuredClone(changed)
  }
}

function commitsPerBurst(runs: number): number {
  return runs >= 1000 ? 80 : runs >= 100 ? 40 : 12
}

function observerFaults(): TimelineEntry[] {
  const burst = (index: number) => FIRST_BURST_AT + index * BURST_SPACING
  return [
    { at: burst(2) + 5, event: { kind: 'drop', observerId: 'phone-resuming' } },
    { at: burst(2) + 5, event: { kind: 'drop', observerId: 'phone-expired' } },
    { at: burst(3) + 10, event: { kind: 'reconnect', observerId: 'phone-resuming' } },
    { at: burst(4) - 50, event: { kind: 'expire-cursors', projectKey: PROJECT_A } },
    { at: burst(4) + 10, event: { kind: 'reconnect', observerId: 'phone-expired' } },
    { at: burst(5) + 30, event: { kind: 'revoke', observerId: 'revoked' } }
  ]
}

function expectedRuns(models: RunModel[]): Record<string, ExpectedRun> {
  return Object.fromEntries(
    models.map((run) => [
      run.runId,
      {
        status: run.status,
        revision: run.revision,
        currentStageId: run.stages[run.stageIndex]?.stageId ?? null,
        updatedAt: run.updatedAt,
        costMicros: String(run.sessions.reduce((total, session) => total + session.micros, 0))
      }
    ])
  )
}

export function buildRunHistoryWorkload(runs: number, seed = WORKLOAD_SEED): RunHistoryWorkload {
  const random = seededRandom(seed + runs)
  const tenantA = Array.from({ length: runs }, (_, index) =>
    createRun(PROJECT_A, TENANT_MARKERS[PROJECT_A], index, random)
  )
  const tenantB = Array.from({ length: Math.max(2, runs / 10) }, (_, index) =>
    createRun(PROJECT_B, TENANT_MARKERS[PROJECT_B], index, random)
  )
  const seedRuns = [...tenantA, ...tenantB].map((run) => ({
    projectKey: run.projectKey,
    runId: run.runId,
    scopeId: `${run.runId}-scope`,
    pipelineName: `Feature delivery ${run.runId}`,
    startedAt: isoAt(0),
    stages: structuredClone(run.stages),
    sample: usageSample(run, run.sessions[0])
  }))
  const timeline: TimelineEntry[] = observerFaults()
  for (let burst = 0; burst < BURSTS; burst += 1) {
    let at = FIRST_BURST_AT + burst * BURST_SPACING
    for (let index = 0; index < commitsPerBurst(runs); index += 1) {
      at += 1 + Math.floor(random() * 14)
      const pool = random() < 0.1 ? tenantB : tenantA
      const run = random() < 0.2 ? pool[0] : pool[Math.floor(random() * pool.length)]
      const correctsCost = run.status === 'completed' || burst === LAST_BURST || random() < 0.25
      timeline.push({
        at,
        event: correctsCost ? changeUsage(run, random) : advanceRun(run, at, random)
      })
    }
  }
  return {
    seed,
    runs,
    seedRuns,
    timeline: timeline.toSorted((left, right) => left.at - right.at),
    expected: { [PROJECT_A]: expectedRuns(tenantA), [PROJECT_B]: expectedRuns(tenantB) }
  }
}

export function workloadDigest(workload: RunHistoryWorkload): string {
  return createHash('sha256').update(JSON.stringify(workload)).digest('hex')
}
