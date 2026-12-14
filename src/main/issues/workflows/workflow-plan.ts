import type Database from '../../sqlite/sync-database'
import {
  oneOffPipelineBlock,
  oneOffPipelineBlockReason,
  type WorkflowPipelineDefinition as PipelineDefinition,
  type WorkflowPipelineLibraryEntry as PipelineLibraryEntry
} from '../../../shared/issues/workflows/workflow-pipeline-selection'
import { IssuesError } from '../../../shared/issues/issues-error'
import type { IssueRecord } from '../../../shared/issues/issue-types'
import type {
  PinnedPlan,
  WorkflowStepState
} from '../../../shared/issues/workflows/workflow-run-types'
import type { StartWorkStep } from '../../../shared/issues/workflows/workflow-types'
import { isStartWorkStep } from '../../../shared/issues/workflows/workflow-types'
import type { IssueWriteScope } from '../issue-store'
import { readText, readNumber, loadIssue } from '../issues-row-mapping'
import { readProject } from '../issues-projects'
import { readDefinition } from './workflow-definitions'
import { sha256, type EngineContext } from './workflow-engine-context'
import { isTerminalRunState } from './workflow-holds'
import type { PlanningPort, WorkflowRuntimePorts } from './workflow-launch-ports'
import { openOffer, readRun, readStep } from './workflow-run-rows'

export type PlanFailure = {
  failed: true
  code:
    | 'pipeline_not_found'
    | 'pipeline_invalid'
    | 'repo_unavailable'
    | 'workstream_unavailable'
    | 'bot_unavailable'
    | 'orchestrator_unavailable'
  reason: string
}

/** What a prepared plan was computed from; the pin transaction compares against it. */
export type PlanBasis = {
  runId: string | null
  issueUid: string
  issueRevision: number
  workflowUid: string
  workflowRev: number
  stepId: string
  /** Null for a run that does not exist yet, or a step the run has not entered. */
  stepState: WorkflowStepState | null
  /** The open offer being replaced, if any. */
  offerId: string | null
}

export type PreparedPlan = {
  basis: PlanBasis
  plan: PinnedPlan | PlanFailure
  pipeline: PipelineLibraryEntry | null
}

export type PlanDeps = {
  planning: PlanningPort
  pipelines: WorkflowRuntimePorts['pipelines']
  project: { key: string; isFolder: boolean; sourceRepoIds: string[] }
  /** The snapshot revision the pipeline's definition would get if pinned now. */
  snapshotRev(entry: PipelineLibraryEntry): number
}

const FOLDER_KEY_PREFIX = 'folder:'
const ACTION_LABEL: Record<PinnedPlan['action'], string> = {
  worktree_run: 'Worktree run',
  new_workstream: 'New workstream',
  feed_workstream: 'Feed workstream',
  hand_to_bot: 'Hand to bot'
}

export function isPlanFailure(plan: PinnedPlan | PlanFailure): plan is PlanFailure {
  return 'failed' in plan
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function pipelineHash(entry: PipelineLibraryEntry): string {
  return sha256(canonicalJson(entry.definition))
}

function withHash(plan: Omit<PinnedPlan, 'hash'>): PinnedPlan {
  const hashed = Object.entries(plan).filter(([key]) => key !== 'summary')
  return { ...plan, hash: sha256(canonicalJson(Object.fromEntries(hashed))) }
}

const EMPTY_PLAN = {
  pipelineId: null,
  pipelineRev: null,
  pipelineHash: null,
  pipelineName: null,
  repoId: null,
  baseRef: null,
  workspaceKey: null,
  orchestratorAgent: null,
  orchestratorModel: null,
  workstreamId: null,
  botId: null
} as const

function failure(code: PlanFailure['code'], reason: string): PlanFailure {
  return { failed: true, code, reason }
}

async function pickPipeline(
  step: Extract<StartWorkStep, { action: 'worktree_run' | 'new_workstream' }>,
  issue: IssueRecord,
  deps: PlanDeps
): Promise<{ entry: PipelineLibraryEntry | null } | PlanFailure> {
  const library = await deps.pipelines.list()
  if (step.pipeline !== undefined) {
    const named = library.find((entry) => entry.id === step.pipeline)
    return named
      ? { entry: named }
      : failure('pipeline_not_found', `No pipeline named "${step.pipeline}"`)
  }
  const fallback = library.find(
    (entry) => entry.valid && entry.definition?.defaultFor.includes(issue.kind)
  )
  if (fallback) {
    return { entry: fallback }
  }
  return step.action === 'worktree_run'
    ? failure('pipeline_not_found', `No pipeline is set for ${issue.kind} issues`)
    : { entry: null }
}

async function resolveRepoWork(
  step: Extract<StartWorkStep, { action: 'worktree_run' | 'new_workstream' }>,
  deps: PlanDeps
): Promise<
  | {
      repoId: string | null
      baseRef: string | null
      workspaceKey: PinnedPlan['workspaceKey']
      label: string
    }
  | PlanFailure
> {
  if (deps.project.isFolder && step.action === 'worktree_run') {
    const key = deps.project.key
    return key.startsWith(FOLDER_KEY_PREFIX)
      ? {
          repoId: null,
          baseRef: null,
          workspaceKey: `folder:${key.slice(FOLDER_KEY_PREFIX.length)}`,
          label: 'in the folder'
        }
      : failure('repo_unavailable', 'This project has no folder to run in')
  }
  const repoId =
    step.repo ?? (deps.project.sourceRepoIds.length === 1 ? deps.project.sourceRepoIds[0] : null)
  if (!repoId) {
    return failure('repo_unavailable', 'Name the repo this step should use')
  }
  const label = await deps.planning.repoLabel(repoId)
  if (label === null) {
    return failure('repo_unavailable', `Repo ${repoId} isn't available on this host`)
  }
  const baseRef = step.base ?? (await deps.planning.baseRefFor({ repoId, worktreeId: null }))
  return baseRef
    ? { repoId, baseRef, workspaceKey: null, label: `${label}/${baseRef}` }
    : failure('repo_unavailable', `No base branch could be found for ${label}`)
}

/**
 * Resolves what a start-work step would launch for an issue. Called only from `preparePlan`,
 * outside any transaction, because it reads the pipeline library and the repo.
 */
export async function resolvePlan(
  step: StartWorkStep,
  issue: IssueRecord,
  deps: PlanDeps
): Promise<{ plan: PinnedPlan | PlanFailure; pipeline: PipelineLibraryEntry | null }> {
  if (step.action === 'feed_workstream') {
    const target = await deps.planning.workstream(step.workstream)
    if (!target || target.archived) {
      return {
        plan: failure('workstream_unavailable', `Workstream ${step.workstream} isn't available`),
        pipeline: null
      }
    }
    const plan = withHash({
      ...EMPTY_PLAN,
      action: step.action,
      workstreamId: target.id,
      summary: `${ACTION_LABEL.feed_workstream} · ${target.name}`
    })
    return { plan, pipeline: null }
  }
  if (step.action === 'hand_to_bot') {
    const bot = await deps.planning.bot(step.bot)
    if (!bot) {
      return {
        plan: failure('bot_unavailable', `Bot ${step.bot} isn't available on this host`),
        pipeline: null
      }
    }
    const plan = withHash({
      ...EMPTY_PLAN,
      action: step.action,
      botId: bot.id,
      summary: `${ACTION_LABEL.hand_to_bot} · ${bot.name}`
    })
    return { plan, pipeline: null }
  }
  const picked = await pickPipeline(step, issue, deps)
  if ('failed' in picked) {
    return { plan: picked, pipeline: null }
  }
  const { entry } = picked
  if (entry) {
    const block = oneOffPipelineBlock(
      entry,
      deps.project.isFolder && step.action === 'worktree_run'
    )
    if (block !== null) {
      const reason = oneOffPipelineBlockReason(block, entry.definition)
      return { plan: failure('pipeline_invalid', `${entry.id}: ${reason}`), pipeline: null }
    }
  }
  const work = await resolveRepoWork(step, deps)
  if ('failed' in work) {
    return { plan: work, pipeline: null }
  }
  const orchestrator = deps.planning.defaultOrchestrator()
  const agent = step.orchestrator ?? orchestrator.agent
  if (!agent) {
    return {
      plan: failure('orchestrator_unavailable', 'No orchestrator agent is configured'),
      pipeline: null
    }
  }
  const model = step.orchestrator === undefined ? orchestrator.model : null
  const pipelineName = entry?.definition?.name ?? entry?.id ?? null
  const plan = withHash({
    ...EMPTY_PLAN,
    action: step.action,
    pipelineId: entry?.id ?? null,
    pipelineRev: entry ? deps.snapshotRev(entry) : null,
    pipelineHash: entry ? pipelineHash(entry) : null,
    pipelineName,
    repoId: work.repoId,
    baseRef: work.baseRef,
    workspaceKey: work.workspaceKey,
    orchestratorAgent: agent,
    orchestratorModel: model,
    summary: [
      ACTION_LABEL[step.action],
      pipelineName ?? 'no pipeline',
      work.label,
      `${agent} orchestrator`
    ].join(' · ')
  })
  return { plan, pipeline: entry }
}

/** The revision `pipeline_id`'s definition has in the snapshot table, or the one it would get. */
export function snapshotRevFor(db: Database.Database, entry: PipelineLibraryEntry): number {
  const hash = pipelineHash(entry)
  const known = db
    .prepare(
      'SELECT rev FROM workflow_pipeline_snapshots WHERE pipeline_id = ? AND content_hash = ?'
    )
    .get(entry.id, hash)
  if (known) {
    return readNumber(known, 'rev')
  }
  const latest = db
    .prepare('SELECT MAX(rev) AS rev FROM workflow_pipeline_snapshots WHERE pipeline_id = ?')
    .get(entry.id)
  return (latest && latest.rev !== null ? readNumber(latest, 'rev') : 0) + 1
}

/** Stores the pipeline's definition under a revision. Called only from `pinPrepared`. */
export function snapshotPipeline(
  scope: IssueWriteScope,
  entry: PipelineLibraryEntry
): { rev: number; hash: string } {
  const hash = pipelineHash(entry)
  const rev = snapshotRevFor(scope.db, entry)
  scope.db
    .prepare(
      `INSERT OR IGNORE INTO workflow_pipeline_snapshots (pipeline_id, rev, content_hash, definition_json, seen_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(entry.id, rev, hash, JSON.stringify(entry.definition), scope.now)
  return { rev, hash }
}

function isPipelineDefinition(value: unknown): value is PipelineDefinition {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'stages' in value &&
    Array.isArray(value.stages)
  )
}

/** The definition a plan pinned, from the snapshot table; never the live library. */
export function pinnedDefinition(db: Database.Database, plan: PinnedPlan): PipelineDefinition {
  const row =
    plan.pipelineId !== null && plan.pipelineRev !== null
      ? db
          .prepare(
            'SELECT definition_json FROM workflow_pipeline_snapshots WHERE pipeline_id = ? AND rev = ?'
          )
          .get(plan.pipelineId, plan.pipelineRev)
      : undefined
  const parsed: unknown = row ? JSON.parse(readText(row, 'definition_json')) : null
  if (!isPipelineDefinition(parsed)) {
    throw new IssuesError('not_found', 'The pinned pipeline definition is not stored')
  }
  return parsed
}

export type PlanInput = {
  issueUid: string
  workflowUid: string
  workflowRev: number
  stepId: string
  runId: string | null
}

/**
 * Reads the issue, the run's definition and the host, resolves the plan and records the basis it
 * came from. Runs outside any transaction; `pinPrepared` compares the basis before it writes.
 */
export async function preparePlan(ctx: EngineContext, input: PlanInput): Promise<PreparedPlan> {
  const db = ctx.store.connection()
  const ports = ctx.ports()
  if (!ports) {
    throw new IssuesError('unavailable', 'Workflow launchers are not bound yet')
  }
  const issue = loadIssue(db, input.issueUid)
  if (!issue) {
    throw new IssuesError('not_found', 'Issue not found')
  }
  const step = readDefinition(db, input.workflowUid, input.workflowRev).steps[input.stepId]
  if (!step || !isStartWorkStep(step)) {
    throw new IssuesError('invalid_argument', `Step ${input.stepId} does not start work`)
  }
  const stepRow = input.runId ? readStep(db, input.runId, input.stepId) : null
  const basis: PlanBasis = {
    ...input,
    issueRevision: issue.revision,
    stepState: stepRow?.state ?? null,
    offerId: input.runId ? (openOffer(db, input.runId, input.stepId)?.id ?? null) : null
  }
  const stored = readProject(db, issue.projectKey)
  const { plan, pipeline } = await resolvePlan(step, issue, {
    planning: ports.planning,
    pipelines: ports.pipelines,
    project: {
      key: issue.projectKey,
      isFolder: issue.projectKey.startsWith(FOLDER_KEY_PREFIX),
      sourceRepoIds: stored?.sourceRepoIds ?? []
    },
    snapshotRev: (entry) => snapshotRevFor(db, entry)
  })
  return { basis, plan, pipeline }
}

/** Whether anything the prepared plan was computed from has changed. */
export function basisIsStale(scope: IssueWriteScope, basis: PlanBasis): boolean {
  const issue = scope.db.prepare('SELECT revision FROM issues WHERE uid = ?').get(basis.issueUid)
  if (!issue || readNumber(issue, 'revision') !== basis.issueRevision) {
    return true
  }
  if (basis.runId === null) {
    const workflow = scope.db
      .prepare('SELECT live_rev, archived_at FROM workflows WHERE uid = ?')
      .get(basis.workflowUid)
    return (
      !workflow || Number(workflow.live_rev) !== basis.workflowRev || workflow.archived_at !== null
    )
  }
  const run = readRun(scope.db, basis.runId)
  if (!run || run.workflowRev !== basis.workflowRev || isTerminalRunState(run.state)) {
    return true
  }
  const step = readStep(scope.db, basis.runId, basis.stepId)
  const offer = openOffer(scope.db, basis.runId, basis.stepId)
  return (step?.state ?? null) !== basis.stepState || (offer?.id ?? null) !== basis.offerId
}

/**
 * Pins a prepared plan in one synchronous transaction, or writes nothing. The only writer of
 * offer rows, `plan_json` and `preapproved_plan_json`, through `apply`. A library change after
 * prepare does not stale it: the prepared definition is what gets snapshotted.
 */
export function pinPrepared(
  scope: IssueWriteScope,
  prepared: PreparedPlan,
  apply: (scope: IssueWriteScope, plan: PinnedPlan) => void
): 'pinned' | 'stale' {
  const { plan } = prepared
  if (isPlanFailure(plan)) {
    throw new IssuesError('invalid_argument', plan.reason)
  }
  if (basisIsStale(scope, prepared.basis)) {
    return 'stale'
  }
  if (prepared.pipeline) {
    if (snapshotRevFor(scope.db, prepared.pipeline) !== plan.pipelineRev) {
      return 'stale'
    }
    snapshotPipeline(scope, prepared.pipeline)
  }
  apply(scope, plan)
  return 'pinned'
}
