import { copyFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  PipelineDefinition,
  PipelineLibraryEntry,
  PipelineRun,
  StageView,
  WorkstreamPipelineApplyParams,
  WorkstreamPipelineSwitchParams,
  WorkstreamStageShowParams
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import {
  createUlid,
  emitSignal,
  resolveWorkstreamId,
  type PipelineRuntimeContext
} from './pipeline-context'
import { PipelineLockedTests } from './pipeline-locked-tests'
import { openStage } from './pipeline-open-ops'
import {
  createPipelineRunRecord,
  findCarriedOverLockedTests,
  findStageAndState,
  resolveStageInputsContext,
  type PipelineCaller
} from './pipeline-stage-helpers'
import { withRepoGateOverrides } from './pipeline-store'
import { withdrawDecisionsInDraft } from './workstream-decision-ledger-edits'
import { workstreamError } from './workstream-escalation-port'

async function withLocalRepoGateOverrides(
  ctx: PipelineRuntimeContext,
  definition: PipelineDefinition,
  workstream: Workstream
): Promise<PipelineDefinition> {
  if (!ctx.deps.pipelines.gateOverridesForRepo) {
    return definition
  }
  const repoIds = new Set<string>()
  for (const member of workstream.members) {
    const resolved = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
    if (resolved?.kind === 'git') {
      repoIds.add(resolved.repoId)
    }
  }
  let enriched = definition
  for (const repoId of repoIds) {
    enriched = withRepoGateOverrides(
      enriched,
      repoId,
      (await ctx.deps.pipelines.gateOverridesForRepo?.(repoId)) ?? {}
    )
  }
  return enriched
}

async function requireValidPipeline(
  ctx: PipelineRuntimeContext,
  pipelineId: string
): Promise<PipelineLibraryEntry> {
  const entry = await ctx.deps.pipelines.get(pipelineId)
  if (!entry.valid || !entry.definition) {
    throw workstreamError('pipeline_invalid', `Pipeline "${pipelineId}" is invalid.`, {
      issues: entry.issues
    })
  }
  return entry
}

export async function applyPipeline(
  ctx: PipelineRuntimeContext,
  id: string,
  params: Omit<WorkstreamPipelineApplyParams, 'id'>,
  caller: PipelineCaller
): Promise<Workstream> {
  if (caller.userTransport !== true) {
    throw workstreamError('caller_not_allowed', 'Only the user can apply a pipeline.')
  }
  const entry = await requireValidPipeline(ctx, params.pipelineId)
  const definition = entry.definition!
  const startStageId = params.startStageId ?? definition.stages[0]?.id
  if (!startStageId || !definition.stages.some((stage) => stage.id === startStageId)) {
    throw workstreamError('stage_not_found', `Stage "${startStageId ?? ''}" not found.`)
  }

  const { workstream: current } = ctx.deps.workstreams.get(id)
  if (current.archivedAt !== null) {
    throw workstreamError('workstream_archived', 'This workstream is archived.')
  }
  if (current.pipelineRun) {
    throw workstreamError(
      'pipeline_already_exists',
      'A pipeline is already applied; use pipelineSwitch to switch.'
    )
  }

  const enrichedDefinition = await withLocalRepoGateOverrides(ctx, definition, current)
  const at = new Date(ctx.now()).toISOString()
  const runId = `prun_${createUlid(ctx.now())}`
  const run = createPipelineRunRecord({
    runId,
    definition: enrichedDefinition,
    startStageId,
    oldRun: null,
    at,
    isSwitch: false
  })

  const updated = await ctx.deps.workstreams.mutate(id, (draft) => {
    if (draft.pipelineRun) {
      throw workstreamError(
        'pipeline_already_exists',
        'A pipeline is already applied; use pipelineSwitch to switch.'
      )
    }
    draft.pipelineRun = run
    draft.activity.push({
      at,
      kind: 'pipeline-applied',
      summary: `Applied pipeline "${definition.name}" starting at ${startStageId}`,
      subject: run.id
    })
  })

  const startStage = definition.stages.find((stage) => stage.id === startStageId)!
  const context = resolveStageInputsContext(run, startStage)
  const missingNote =
    context.missingInputs.length > 0 ? ` (missing inputs: ${context.missingInputs.join(', ')})` : ''
  const summary = `Applied pipeline "${definition.name}" starting at ${startStage.name}${missingNote}`
  emitSignal(ctx, id, 'pipeline-applied', run.id, summary, true)

  await openStage(ctx, id, startStageId)
  return ctx.deps.workstreams.get(id).workstream ?? updated
}

export async function switchPipeline(
  ctx: PipelineRuntimeContext,
  id: string,
  params: Omit<WorkstreamPipelineSwitchParams, 'id'>,
  caller: PipelineCaller
): Promise<Workstream> {
  if (caller.userTransport !== true) {
    throw workstreamError('caller_not_allowed', 'Only the user can switch pipelines.')
  }
  const entry = await requireValidPipeline(ctx, params.pipelineId)
  const definition = entry.definition!
  const startStage = definition.stages.find((stage) => stage.id === params.startStageId)
  if (!startStage) {
    throw workstreamError('stage_not_found', `Stage "${params.startStageId}" not found.`)
  }

  const { workstream: current } = ctx.deps.workstreams.get(id)
  if (current.archivedAt !== null) {
    throw workstreamError('workstream_archived', 'This workstream is archived.')
  }

  const enrichedDefinition = await withLocalRepoGateOverrides(ctx, definition, current)
  const at = new Date(ctx.now()).toISOString()
  const runId = `prun_${createUlid(ctx.now())}`
  const carriedLocked = findCarriedOverLockedTests(
    current.pipelineRun ?? null,
    enrichedDefinition,
    params.startStageId
  )
  if (ctx.deps.userDataDir && current.pipelineRun && carriedLocked.length > 0) {
    const lockedTests = new PipelineLockedTests(ctx.deps.userDataDir)
    for (const item of carriedLocked) {
      const srcPath = lockedTests.pathFor(id, current.pipelineRun.id, item.oldStageId)
      const dstPath = lockedTests.pathFor(id, runId, item.newStageId)
      await mkdir(dirname(dstPath), { recursive: true })
      await copyFile(srcPath, dstPath)
    }
  }

  let withdrawn: { decisionId: string; askId: string | null; batchId: string | null }[] = []
  const oldLiveSessionIds: string[] = []
  let createdRun: PipelineRun | null = null

  const updated = await ctx.deps.workstreams.mutate(id, (draft) => {
    const oldRun = draft.pipelineRun ?? null
    if (oldRun) {
      withdrawn = withdrawDecisionsInDraft(
        draft,
        (decision) => decision.stage?.pipelineRunId === oldRun.id,
        'Withdrawn: pipeline switched',
        at
      )
      for (const oldState of Object.values(oldRun.stages)) {
        for (const binding of oldState.sessions) {
          if (binding.endedAt === null) {
            binding.endedAt = at
            oldLiveSessionIds.push(binding.sessionId)
          }
        }
      }
    }

    const nextRun = createPipelineRunRecord({
      runId,
      definition: enrichedDefinition,
      startStageId: params.startStageId,
      oldRun,
      at,
      isSwitch: true
    })
    createdRun = nextRun
    draft.pipelineRun = nextRun
    draft.activity.push({
      at,
      kind: 'pipeline-switched',
      summary: `Switched pipeline to "${definition.name}" at ${startStage.name}`,
      subject: nextRun.id
    })
  })

  for (const sessionId of oldLiveSessionIds) {
    await ctx.deps.stopSession(sessionId).catch((error) => {
      console.warn('[pipelines] failed to stop old run session on switch', sessionId, error)
    })
    ctx.deps.onSessionStopped?.(id, sessionId)
  }

  if (withdrawn.length > 0) {
    await ctx.deps.retireWithdrawnAsks?.(updated, withdrawn)
  }

  const run = createdRun ?? updated.pipelineRun!
  const context = resolveStageInputsContext(run, startStage)
  const missingNote =
    context.missingInputs.length > 0 ? ` (missing inputs: ${context.missingInputs.join(', ')})` : ''
  const summary = `Switched pipeline to "${definition.name}" starting at ${startStage.name}${missingNote}`
  emitSignal(ctx, id, 'pipeline-switched', run.id, summary, true)

  await openStage(ctx, id, params.startStageId)
  return ctx.deps.workstreams.get(id).workstream
}

export function showStage(
  ctx: PipelineRuntimeContext,
  id: string | undefined,
  params: Omit<WorkstreamStageShowParams, 'id'>,
  caller: PipelineCaller
): StageView {
  const workstreamId = resolveWorkstreamId(ctx, id, caller)
  const { workstream } = ctx.deps.workstreams.get(workstreamId)
  const run = workstream.pipelineRun
  if (!run) {
    throw workstreamError('pipeline_not_active', 'Workstream has no pipeline.')
  }
  const targetStageId = params.stageId ?? run.currentStageId
  if (!targetStageId) {
    throw workstreamError('stage_not_found', 'No current stage is set.')
  }
  const found = findStageAndState(run, targetStageId)
  if (!found) {
    throw workstreamError('stage_not_found', `Stage "${targetStageId}" not found.`)
  }
  const context = resolveStageInputsContext(run, found.stage)
  return {
    pipelineId: run.pipelineId,
    pipelineName: run.definition.name,
    stage: found.stage,
    state: found.state,
    previousHandoff: context.previousHandoff,
    resolvedInputs: context.resolvedInputs
  }
}
