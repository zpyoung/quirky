import { resolve as resolvePath } from 'node:path'
import type { z } from 'zod'
import {
  ONE_OFF_RUN_ERROR_CODES,
  workstreamOneOffListParams,
  workstreamOneOffStartParams,
  workstreamOneOffStopParams,
  type OneOffWarning,
  type WorkstreamOneOffListResult,
  type WorkstreamOneOffStartResult,
  type WorkstreamOneOffStopResult
} from '../../shared/fork-workstreams/one-off-run-contract'
import {
  WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY,
  oneOffWaitingDecisionCount
} from '../../shared/fork-workstreams/one-off-run'
import type {
  TrackerRef,
  Workstream,
  WorkstreamGetResult,
  WorkstreamSummary
} from '../../shared/fork-workstreams/workstream-types'
import type { RuntimeRpcSuccess } from '../runtime/types'
import type { RuntimeStatus, RuntimeWorktreeRecord } from '../../shared/runtime-types'
import type { FolderWorkspace, WorkspaceKey } from '../../shared/folder-workspace-types'
import {
  isWorkspaceKey,
  parseWorkspaceKey,
  worktreeWorkspaceKey
} from '../../shared/workspace-scope'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { normalizeWorktreeSelectorForCaller, resolveCurrentWorktreeSelection } from '../selectors'

const WAIT_POLL_INTERVAL_MS = 5_000

const EXIT_FINISHED = 0
const EXIT_ENDED_UNFINISHED = 1
const EXIT_NEEDS_DECISION = 3

type WaitState = Pick<Workstream, 'oneOff' | 'decisions'>

/** Exit code for a run that has settled; null while it is still running with nothing waiting on the user. */
export function oneOffWaitExitCode(run: WaitState): number | null {
  switch (run.oneOff?.outcome) {
    case 'finished':
      return EXIT_FINISHED
    case 'stopped':
    case 'worktree-removed':
      return EXIT_ENDED_UNFINISHED
    default:
      return oneOffWaitingDecisionCount(run) > 0 ? EXIT_NEEDS_DECISION : null
  }
}

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

function parseParams<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.join('.')
    throw invalid(`${path ? `${path}: ` : ''}${issue?.message ?? 'invalid arguments'}`)
  }
  return parsed.data
}

async function requireOneOffCapability(context: HandlerContext): Promise<void> {
  const status = await context.client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky version does not support pipeline runs. Update or restart Quirky and try again.'
    )
  }
}

/** Start and stop refusals carry the user-facing reason; surface them as argument errors (exit 2). */
async function callRefusable<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (
      error instanceof RuntimeClientError &&
      error.code !== 'not_found' &&
      ONE_OFF_RUN_ERROR_CODES.some((code) => code === error.code)
    ) {
      throw invalid(error.message)
    }
    throw error
  }
}

const GITHUB_SHORTHAND = /^([\w.-]+\/[\w.-]+)#(\d+)$/
const QUIRKY_ISSUE_KEY = /^QRK-\d+$/i

function trackerFromUrl(raw: string): TrackerRef | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  const segments = url.pathname.split('/').filter(Boolean)
  const make = (provider: TrackerRef['provider'], key: string): TrackerRef => ({
    provider,
    key,
    url: url.toString(),
    title: key
  })
  if (url.hostname === 'github.com' && segments.length >= 4) {
    const [owner, repo, kind, number] = segments
    if ((kind === 'issues' || kind === 'pull') && /^\d+$/.test(number)) {
      return make('github', `${owner}/${repo}#${number}`)
    }
  }
  if (url.hostname === 'linear.app') {
    const issueAt = segments.indexOf('issue')
    const key = issueAt === -1 ? undefined : segments[issueAt + 1]
    if (key) {
      return make('linear', key)
    }
  }
  if (url.hostname.endsWith('.atlassian.net')) {
    const browseAt = segments.indexOf('browse')
    const key = browseAt === -1 ? undefined : segments[browseAt + 1]
    if (key) {
      return make('jira', key)
    }
  }
  const dashAt = segments.indexOf('-')
  if (url.hostname.includes('gitlab') && dashAt > 0) {
    const [kind, number] = [segments[dashAt + 1], segments[dashAt + 2]]
    if ((kind === 'issues' || kind === 'merge_requests') && /^\d+$/.test(number ?? '')) {
      return make('gitlab', `${segments.slice(0, dashAt).join('/')}#${number}`)
    }
  }
  return null
}

/** Maps an `--issue` value to the tracker ref the run records; the app fills in the issue title. */
export function parseIssueRef(raw: string): TrackerRef {
  const value = raw.trim()
  const shorthand = GITHUB_SHORTHAND.exec(value)
  if (shorthand) {
    const key = `${shorthand[1]}#${shorthand[2]}`
    return {
      provider: 'github',
      key,
      url: `https://github.com/${shorthand[1]}/issues/${shorthand[2]}`,
      title: key
    }
  }
  if (QUIRKY_ISSUE_KEY.test(value)) {
    const key = value.toUpperCase()
    return { provider: 'quirky', key, url: '', title: key }
  }
  const fromUrl = trackerFromUrl(value)
  if (fromUrl) {
    return fromUrl
  }
  throw invalid(
    `--issue "${raw}" is not recognized. Use an issue URL, owner/repo#number, or a Quirky key such as QRK-12.`
  )
}

type ResolvedWorkspace = { workspaceKey: string; hostId?: string }

function toWorkspaceKey(worktreeId: string): string {
  return isWorkspaceKey(worktreeId) ? worktreeId : worktreeWorkspaceKey(worktreeId)
}

async function resolveWorkspaceKeyHost(
  key: WorkspaceKey,
  context: HandlerContext
): Promise<ResolvedWorkspace> {
  const scope = parseWorkspaceKey(key)
  if (scope?.type === 'folder') {
    const listed = await context.client.call<{ folderWorkspaces: FolderWorkspace[] }>(
      'folderWorkspace.list',
      {}
    )
    const folder = listed.result.folderWorkspaces.find((row) => row.id === scope.folderWorkspaceId)
    return {
      workspaceKey: key,
      ...(folder?.executionHostId ? { hostId: folder.executionHostId } : {})
    }
  }
  const shown = await context.client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree: `id:${scope?.worktreeId ?? key}`
  })
  const { hostId } = shown.result.worktree
  return { workspaceKey: key, ...(hostId ? { hostId } : {}) }
}

/** Resolves `--worktree` (default: the current directory) to the workspace key and host a run targets. */
async function resolveWorkspace(context: HandlerContext): Promise<ResolvedWorkspace> {
  const raw = getOptionalStringFlag(context.flags, 'worktree')
  const wantsCurrent = raw === undefined || raw === '.' || raw === 'active' || raw === 'current'
  if (wantsCurrent) {
    const selection = await resolveCurrentWorktreeSelection(context.cwd, context.client, {
      inferRepo: false
    })
    return {
      workspaceKey: toWorkspaceKey(selection.worktreeId),
      ...(selection.hostId ? { hostId: selection.hostId } : {})
    }
  }
  if (isWorkspaceKey(raw)) {
    return resolveWorkspaceKeyHost(raw, context)
  }
  const isPath = raw.startsWith('/') || raw.startsWith('./') || raw.startsWith('../')
  const selector = isPath
    ? `path:${resolvePath(context.cwd, raw)}`
    : await normalizeWorktreeSelectorForCaller(raw, context.cwd, context.client)
  const shown = await context.client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', {
    worktree: selector
  })
  const { id, hostId } = shown.result.worktree
  return { workspaceKey: toWorkspaceKey(id), ...(hostId ? { hostId } : {}) }
}

/** The `workstream.oneOffStart` params for the `pipeline run` flags and the resolved worktree. */
export function buildStartParams(
  flags: Map<string, string | boolean>,
  workspace: ResolvedWorkspace
): unknown {
  const issue = getOptionalStringFlag(flags, 'issue')
  return {
    workspaceKey: workspace.workspaceKey,
    ...(workspace.hostId ? { hostId: workspace.hostId } : {}),
    pipelineId: getRequiredStringFlag(flags, 'pipeline'),
    ...optional('goal', getOptionalStringFlag(flags, 'goal')),
    ...(issue === undefined ? {} : { tracker: parseIssueRef(issue) }),
    ...optional('startStageId', getOptionalStringFlag(flags, 'start-stage')),
    ...optional('orchestratorAgent', getOptionalStringFlag(flags, 'orchestrator'))
  }
}

function optional(key: string, value: string | undefined): Record<string, string> {
  return value === undefined ? {} : { [key]: value }
}

type RunStageSummary = { stage: string | null; stageIndex: number; stageCount: number }

/** Current stage id with its 1-based position; index 0 when the run has no open stage. */
export function summarizeRunStage(run: Pick<Workstream, 'pipelineRun'>): RunStageSummary {
  const pipelineRun = run.pipelineRun
  if (!pipelineRun) {
    return { stage: null, stageIndex: 0, stageCount: 0 }
  }
  const stages = pipelineRun.definition.stages
  const position = stages.findIndex((stage) => stage.id === pipelineRun.currentStageId)
  return {
    stage: pipelineRun.currentStageId,
    stageIndex: position === -1 ? 0 : position + 1,
    stageCount: stages.length
  }
}

function describeWarning(warning: OneOffWarning): string {
  return warning.kind === 'dirty-files'
    ? `${warning.count} uncommitted ${warning.count === 1 ? 'file' : 'files'} will be part of this run.`
    : `A live agent session is open in this worktree: ${warning.label}`
}

export type RunWaitSettlement = { exitCode: number; run: Workstream }

/** Polls until the run ends or needs a decision; `sleep` is injected so tests need no timers. */
export async function waitForRunToSettle(
  fetchRun: () => Promise<Workstream>,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
): Promise<RunWaitSettlement> {
  for (;;) {
    const run = await fetchRun()
    if (!run.oneOff) {
      throw invalid(`${run.id} is not a pipeline run`)
    }
    const exitCode = oneOffWaitExitCode(run)
    if (exitCode !== null) {
      return { exitCode, run }
    }
    await sleep(WAIT_POLL_INTERVAL_MS)
  }
}

function describeSettlement({ exitCode, run }: RunWaitSettlement): string {
  if (exitCode === EXIT_NEEDS_DECISION) {
    return `Run ${run.id} needs a decision.`
  }
  return `Run ${run.id} ${run.oneOff?.outcome ?? 'ended'}.`
}

async function waitAndReport(
  context: HandlerContext,
  runId: string,
  startSummary: Record<string, unknown> = {}
): Promise<void> {
  const settlement = await waitForRunToSettle(async () => {
    const response = await context.client.call<WorkstreamGetResult>('workstream.get', {
      id: runId
    })
    return response.result.workstream
  })
  const { run, exitCode } = settlement
  const result = {
    ...startSummary,
    runId: run.id,
    outcome: exitCode === EXIT_NEEDS_DECISION ? 'needs-decision' : (run.oneOff?.outcome ?? null),
    waitingDecisions: oneOffWaitingDecisionCount(run),
    prUrl: run.oneOff?.prUrl ?? null
  }
  printResult(
    { id: 'pipeline-wait', ok: true, result, _meta: { runtimeId: 'cli' } },
    context.json,
    () => describeSettlement(settlement)
  )
  if (exitCode !== 0) {
    process.exitCode = exitCode
  }
}

function formatRunRow(run: WorkstreamSummary): string {
  const info = run.oneOff
  const state = info?.outcome ?? 'active'
  const pr = info?.prUrl ? `  ${info.prUrl}` : ''
  return `${run.id}  ${state}  ${info?.workspaceLabel ?? ''}  ${info?.goal ?? run.name}${pr}`
}

function formatRunList(result: WorkstreamOneOffListResult): string {
  return result.runs.length === 0 ? 'No pipeline runs.' : result.runs.map(formatRunRow).join('\n')
}

function runIdFlag(context: HandlerContext): string {
  return getRequiredStringFlag(context.flags, 'run-id')
}

export const PIPELINE_HANDLERS: Record<string, CommandHandler> = {
  'pipeline run': async (context) => {
    await requireOneOffCapability(context)
    const workspace = await resolveWorkspace(context)
    const params = parseParams(
      workstreamOneOffStartParams,
      buildStartParams(context.flags, workspace)
    )
    const response = await callRefusable(() =>
      context.client.call<WorkstreamOneOffStartResult>('workstream.oneOffStart', params)
    )
    const { workstream, warnings } = response.result
    for (const warning of warnings) {
      console.error(describeWarning(warning))
    }
    const wait = context.flags.get('wait') === true
    const summary = { runId: workstream.id, ...summarizeRunStage(workstream), warnings }
    if (wait && context.json) {
      await waitAndReport(context, workstream.id, summary)
      return
    }
    const started: RuntimeRpcSuccess<typeof summary> = { ...response, result: summary }
    printResult(started, context.json, (value) =>
      value.stage === null
        ? `Started run ${value.runId}.`
        : `Started run ${value.runId} at stage ${value.stage} (${value.stageIndex}/${value.stageCount}).`
    )
    if (wait) {
      await waitAndReport(context, workstream.id)
    }
  },
  'pipeline stop': async (context) => {
    const params = parseParams(workstreamOneOffStopParams, { workstreamId: runIdFlag(context) })
    await requireOneOffCapability(context)
    const response = await callRefusable(() =>
      context.client.call<WorkstreamOneOffStopResult>('workstream.oneOffStop', params)
    )
    printResult(response, context.json, (result) => `Stopped run ${result.workstream.id}.`)
  },
  'pipeline runs': async (context) => {
    await requireOneOffCapability(context)
    const all = context.flags.get('all') === true
    const workspace = all ? null : await resolveWorkspace(context)
    const params = parseParams(workstreamOneOffListParams, {
      includeActive: true,
      ...(all ? { all: true } : {}),
      ...(workspace ? { workspaceKey: workspace.workspaceKey } : {}),
      ...(workspace?.hostId ? { hostId: workspace.hostId } : {})
    })
    const response = await context.client.call<WorkstreamOneOffListResult>(
      'workstream.oneOffList',
      params
    )
    printResult(response, context.json, formatRunList)
  },
  'pipeline wait': async (context) => {
    const runId = runIdFlag(context)
    await requireOneOffCapability(context)
    await waitAndReport(context, runId)
  }
}
