import { basename } from 'node:path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host'
import type { WorkspaceKey } from '../../../../../shared/folder-workspace-types'
import {
  oneOffPipelineBlock,
  oneOffPipelineBlockReason
} from '../../../../../shared/fork-workstreams/one-off-run'
import {
  workstreamOneOffListParams,
  workstreamOneOffPreflightParams,
  workstreamOneOffStartParams,
  workstreamOneOffStopParams,
  type OneOffWarning,
  type WorkstreamOneOffPreflightResult
} from '../../../../../shared/fork-workstreams/one-off-run-contract'
import { projectWorkstreamForWire } from '../../../../../shared/fork-workstreams/workstream-activity-wire'
import type {
  OneOffStarter,
  Workstream
} from '../../../../../shared/fork-workstreams/workstream-types'
import {
  normalizeWorkspaceSessionKeyToWorkspaceId,
  parseWorkspaceKey
} from '../../../../../shared/workspace-scope'
import { getStatus } from '../../../../git/status'
import { readAgentRows } from '../../../../fork-workstreams/workstream-agent-rows'
import { oneOffError } from '../../../../fork-workstreams/workstream-one-off-create'
import { workstreamError } from '../../../../fork-workstreams/workstream-escalation-port'
import { readAgentSessionRecordStore } from '../../../orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../../../quirky-runtime'
import { defineMethod, type RpcContext } from '../../core'
import { PublicRpcError } from '../../public-rpc-error'
import { requireWorkstreamPipelines } from './pipelines'
import { requireWorkstreamService, resolveWorkstreamCaller } from './workstream-rpc-caller'

type ResolvedWorkspace = { path: string | null; label: string; isFolder: boolean }

function workspaceNotFound(workspaceKey: string): PublicRpcError {
  return new PublicRpcError(
    'not_found',
    'selector_not_found',
    [],
    { workspaceKey },
    `No workspace ${workspaceKey}.`
  )
}

function localBranchName(branch: string): string {
  return branch.replace(/^refs\/heads\//, '')
}

/** Path, display label and kind of the workspace; a workspace on another host has no local path. */
async function resolveWorkspace(
  runtime: QuirkyRuntimeService,
  hostId: string,
  workspaceKey: WorkspaceKey
): Promise<ResolvedWorkspace> {
  const scope = parseWorkspaceKey(workspaceKey)
  if (!scope) {
    throw workspaceNotFound(workspaceKey)
  }
  const isLocal = hostId === LOCAL_EXECUTION_HOST_ID
  if (scope.type === 'folder') {
    const folder = runtime
      .listFolderWorkspaces()
      .find((entry) => entry.id === scope.folderWorkspaceId)
    if (folder) {
      return { path: folder.folderPath, label: folder.name, isFolder: true }
    }
    if (isLocal) {
      throw workspaceNotFound(workspaceKey)
    }
    return { path: null, label: scope.folderWorkspaceId, isFolder: true }
  }
  if (!isLocal) {
    return { path: null, label: basename(scope.worktreeId), isFolder: false }
  }
  try {
    const worktree = await runtime.showManagedWorktree(`id:${scope.worktreeId}`)
    return {
      path: worktree.path,
      label: worktree.branch ? localBranchName(worktree.branch) : basename(worktree.path),
      isFolder: false
    }
  } catch {
    throw workspaceNotFound(workspaceKey)
  }
}

async function readDirtyFiles(workspace: ResolvedWorkspace): Promise<string[]> {
  if (workspace.isFolder || workspace.path === null) {
    return []
  }
  try {
    const status = await getStatus(workspace.path, { includeLineStats: false })
    return [...new Set(status.entries.map((entry) => entry.path))]
  } catch {
    return []
  }
}

/** Agent sessions working in the workspace; best effort, so an unreadable status store reads as none. */
function readLiveAgentLabels(
  runtime: QuirkyRuntimeService,
  workspaceKey: WorkspaceKey
): { label: string }[] {
  try {
    const wanted = normalizeWorkspaceSessionKeyToWorkspaceId(workspaceKey)
    return readAgentRows(runtime)
      .filter(
        (row) =>
          (row.phase === 'working' || row.phase === 'needs-you') &&
          row.workspaceId !== null &&
          normalizeWorkspaceSessionKeyToWorkspaceId(row.workspaceId) === wanted
      )
      .map(() => ({ label: 'An agent session' }))
  } catch {
    return []
  }
}

function runProgress(workstream: Workstream): {
  stageName: string | null
  stageIndex: number
  stageCount: number
} {
  const run = workstream.pipelineRun
  const stages = run?.definition.stages ?? []
  const index = stages.findIndex((stage) => stage.id === run?.currentStageId)
  return {
    stageName: index === -1 ? null : (stages[index]?.name ?? null),
    stageIndex: index + 1,
    stageCount: stages.length
  }
}

async function resolveStarter(context: RpcContext, params: unknown): Promise<OneOffStarter> {
  const caller = await resolveWorkstreamCaller(context, 'workstream.oneOffStart', params)
  if (caller.agentSessionId === null) {
    return { kind: 'user' }
  }
  const record = readAgentSessionRecordStore()?.getRecord(caller.agentSessionId)
  return {
    kind: 'agent',
    agentSessionId: caller.agentSessionId,
    label: record?.conversationName ?? null
  }
}

function resolveOrchestratorAgent(runtime: QuirkyRuntimeService, requested?: string): string {
  const agent = requested ?? runtime.requireStore().getSettings().defaultTuiAgent
  if (!agent || agent === 'blank') {
    throw oneOffError(
      'one_off_orchestrator_unavailable',
      'Pick an orchestrator agent, or set a default agent in Settings.'
    )
  }
  return agent
}

export const WORKSTREAM_ONE_OFF_METHODS = [
  defineMethod({
    name: 'workstream.oneOffPreflight',
    permission: 'workspace',
    params: workstreamOneOffPreflightParams,
    handler: async (params, { runtime }): Promise<WorkstreamOneOffPreflightResult> => {
      const service = requireWorkstreamService(runtime)
      const hostId = params.hostId ?? LOCAL_EXECUTION_HOST_ID
      const target = { hostId, workspaceKey: params.workspaceKey }
      const workspace = await resolveWorkspace(runtime, hostId, params.workspaceKey)
      const active = service.oneOff.activeFor(target)
      const holder = service.oneOff.ordinaryHolderOf(target)
      const entries = await requireWorkstreamPipelines(runtime).store.list()
      return {
        workspaceLabel: workspace.label,
        isFolder: workspace.isFolder,
        activeRun: active
          ? { workstreamId: active.id, name: active.name, ...runProgress(active) }
          : null,
        otherWorkstream: holder,
        dirtyFiles: await readDirtyFiles(workspace),
        liveAgentSessions: readLiveAgentLabels(runtime, params.workspaceKey),
        pipelines: entries.map((entry) => {
          const block = oneOffPipelineBlock(entry, workspace.isFolder)
          const stages = entry.definition?.stages ?? []
          return {
            id: entry.id,
            name: entry.definition?.name ?? entry.id,
            available: block === null,
            reason: block,
            stageCount: stages.length,
            stages: stages.map((stage) => ({ id: stage.id, name: stage.name }))
          }
        })
      }
    }
  }),
  defineMethod({
    name: 'workstream.oneOffStart',
    permission: 'workspace',
    params: workstreamOneOffStartParams,
    handler: async (params, context) => {
      const { runtime } = context
      const service = requireWorkstreamService(runtime)
      const goal = params.goal?.trim() ?? ''
      const tracker = params.tracker ?? null
      if (goal === '' && tracker === null) {
        throw oneOffError('one_off_goal_required', 'Add a goal or an issue to run a pipeline.')
      }
      const hostId = params.hostId ?? LOCAL_EXECUTION_HOST_ID
      const target = { hostId, workspaceKey: params.workspaceKey }
      const active = service.oneOff.activeFor(target)
      if (active) {
        throw oneOffError(
          'one_off_run_active',
          `${active.name} is already running here (run ${active.id}).`,
          { workstreamId: active.id }
        )
      }
      const holder = service.oneOff.ordinaryHolderOf(target)
      if (holder) {
        throw workstreamError(
          'workspace_in_other_workstream',
          `In workstream ${holder.name}. Use its pipeline instead.`,
          { workstreamId: holder.id }
        )
      }
      const workspace = await resolveWorkspace(runtime, hostId, params.workspaceKey)
      const entry = await requireWorkstreamPipelines(runtime).store.get(params.pipelineId)
      const block = oneOffPipelineBlock(entry, workspace.isFolder)
      if (block !== null) {
        throw oneOffError(
          'one_off_pipeline_unavailable',
          oneOffPipelineBlockReason(block, entry.definition),
          { pipelineId: entry.id, reason: block }
        )
      }
      const definition = entry.definition
      if (definition === null) {
        throw oneOffError(
          'one_off_pipeline_unavailable',
          'Fix this pipeline in Settings › Pipelines'
        )
      }
      if (
        params.startStageId !== undefined &&
        !definition.stages.some((stage) => stage.id === params.startStageId)
      ) {
        throw workstreamError('stage_not_found', `Stage "${params.startStageId}" not found.`)
      }
      const orchestratorAgent = resolveOrchestratorAgent(runtime, params.orchestratorAgent)
      const startedBy = await resolveStarter(context, params)

      const warnings: OneOffWarning[] = []
      const dirtyFiles = await readDirtyFiles(workspace)
      if (dirtyFiles.length > 0) {
        warnings.push({ kind: 'dirty-files', count: dirtyFiles.length })
      }
      for (const session of readLiveAgentLabels(runtime, params.workspaceKey)) {
        warnings.push({ kind: 'live-agent', label: session.label })
      }

      const workstream = await service.oneOff.create({
        workspaceKey: params.workspaceKey,
        hostId,
        workspaceLabel: workspace.label,
        pipelineId: entry.id,
        pipelineName: definition.name,
        goal,
        tracker,
        startStageId: params.startStageId ?? null,
        orchestratorAgent,
        orchestratorModel: params.orchestratorModel ?? null,
        startedBy
      })
      return { workstream: projectWorkstreamForWire(workstream), warnings }
    }
  }),
  defineMethod({
    name: 'workstream.oneOffStop',
    permission: 'workspace',
    params: workstreamOneOffStopParams,
    handler: async (params, { runtime }) => {
      const service = requireWorkstreamService(runtime)
      let existing: Workstream
      try {
        existing = service.get(params.workstreamId).workstream
      } catch {
        throw oneOffError('not_found', `No run ${params.workstreamId}.`)
      }
      if (!existing.oneOff) {
        throw oneOffError('not_one_off', `${existing.name} is a workstream, not a pipeline run.`)
      }
      if (existing.archivedAt !== null) {
        throw oneOffError('already_archived', `${existing.name} has already ended.`)
      }
      return {
        workstream: projectWorkstreamForWire(
          await service.oneOff.archive(params.workstreamId, 'stopped')
        )
      }
    }
  }),
  defineMethod({
    name: 'workstream.oneOffList',
    permission: 'workspace',
    params: workstreamOneOffListParams,
    handler: async (params, { runtime }) => {
      const service = requireWorkstreamService(runtime)
      const hostId = params.hostId ?? LOCAL_EXECUTION_HOST_ID
      const summaries = [
        ...(await service.list({ archived: false })),
        ...(await service.list({ archived: true }))
      ]
      const runs = summaries
        .filter((summary) => {
          const oneOff = summary.oneOff
          if (!oneOff) {
            return false
          }
          if (params.includeActive === false && summary.archivedAt === null) {
            return false
          }
          return (
            params.all === true ||
            params.workspaceKey === undefined ||
            (oneOff.workspaceKey === params.workspaceKey && oneOff.hostId === hostId)
          )
        })
        .toSorted((left, right) =>
          (right.oneOff?.startedAt ?? '').localeCompare(left.oneOff?.startedAt ?? '')
        )
      return { runs }
    }
  })
]
