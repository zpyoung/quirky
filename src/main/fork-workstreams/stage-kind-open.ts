import type {
  PipelineRun,
  PipelineStage,
  StageAdvanceResult,
  StageDecisionDegradedReason
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Workstream } from '../../shared/fork-workstreams/workstream-types'
import { fileApprovalAndWait } from './pipeline-advance-ops'
import { emitSignal, readHeadsForMembers, type PipelineRuntimeContext } from './pipeline-context'
import { isLocalHostId } from './pipeline-git-readers'
import { buildStageDecisionQuestion, findUnsettledStageDecision } from './pipeline-stage-helpers'
import { openReviewStage } from './review-stage-ops'
import { resolveReviewTargets } from './review-stage-round-inputs'
import { runInBackground, scheduleTaskGraphPass, stageKindSeams } from './stage-kind-runtime'
import { oneLine } from './workstream-decision-records'
import { workstreamError } from './workstream-escalation-port'

const INSTRUCTIONS_MAX = 400

/** What the orchestrator is told when a task-graph stage opens: its instructions and the next step. */
export function stageOpenedNote(stage: PipelineStage): string {
  if (stage.kind !== 'task-graph') {
    return ''
  }
  const instructions =
    stage.prompt === null ? '' : ` (instructions: ${oneLine(stage.prompt, INSTRUCTIONS_MAX)})`
  return `${instructions} - submit the task graph with "quirky workstream stage tasks submit"`
}

/** Opens a Review stage, or re-runs its entry gate while no round exists; one run at a time. */
export async function runReviewOpen(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string
): Promise<void> {
  const key = `review-open:${wsId}:${stageId}`
  if (ctx.inFlightAdvances.has(key)) {
    return
  }
  ctx.inFlightAdvances.add(key)
  try {
    await openReviewStage(ctx, wsId, stageId, stageKindSeams(ctx).review)
  } finally {
    ctx.inFlightAdvances.delete(key)
  }
}

/** Why no member can be reviewed here: a remote member needs the peer, anything else is a folder. */
export function degradedReasons(workstream: Workstream): StageDecisionDegradedReason[] {
  const reasons = new Set<StageDecisionDegradedReason>()
  for (const member of workstream.members) {
    reasons.add(
      isLocalHostId(member.hostId, workstream.ownerHostId) ? 'folder' : 'remote-host-unsupported'
    )
  }
  return reasons.size > 0 ? [...reasons] : ['folder']
}

/** The approval that stands in for a Review stage no lens can run on; one per stage at a time. */
export async function fileDegradedReviewApproval(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stage: PipelineStage
): Promise<StageAdvanceResult> {
  const { workstream } = ctx.deps.workstreams.get(wsId)
  const run = workstream.pipelineRun
  const state = run?.stages[stage.id]
  if (!run || !state) {
    throw workstreamError('pipeline_not_active', 'Workstream has no running pipeline.')
  }
  const existing = findUnsettledStageDecision(workstream, run.id, stage.id, 'stage-approval')
  if (existing) {
    return { outcome: 'needs-decision', workstream, decision: existing }
  }
  const degradedFrom = degradedReasons(workstream)
  const memberKeys = workstream.members.map((member) => member.workspaceKey)
  const decision = await fileApprovalAndWait(ctx, wsId, run.id, stage, state, {
    kind: 'stage-approval',
    question: buildStageDecisionQuestion({
      kind: 'stage-approval',
      stage,
      state,
      degradedFrom,
      memberKeys,
      mergedHandoff: stage.handoffApproval
    }),
    degradedFrom,
    memberKeys
  })
  return {
    outcome: 'needs-decision',
    workstream: ctx.deps.workstreams.get(wsId).workstream,
    decision
  }
}

async function openDegradedReview(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  run: PipelineRun,
  stage: PipelineStage
): Promise<void> {
  const heads = await readHeadsForMembers(ctx, workstream, workstream.members)
  const at = new Date(ctx.now()).toISOString()
  const summary = `Opened stage ${stage.name}: no member can be reviewed on this host, so an approval replaces the lens rounds`
  let opened = false
  await ctx.deps.workstreams.mutate(workstream.id, (draft) => {
    const draftRun = draft.pipelineRun
    const draftState = draftRun?.stages[stage.id]
    if (!draftRun || draftRun.id !== run.id || draftState?.status !== 'waiting') {
      return
    }
    draftRun.currentStageId = stage.id
    draftState.status = 'open'
    draftState.openedAt = at
    draftState.startingCommitByMember = heads
    draft.activity.push({ at, kind: 'stage-opened', summary, subject: stage.id })
    draftRun.updatedAt = at
    opened = true
  })
  if (opened) {
    emitSignal(ctx, workstream.id, 'stage-opened', `${stage.id}:0`, summary, false)
    await fileDegradedReviewApproval(ctx, workstream.id, stage)
  }
}

/** `openReviewStage` owns the open transition and stays silent, so the stage-opened note is added here. */
async function recordReviewOpened(
  ctx: PipelineRuntimeContext,
  wsId: string,
  runId: string,
  stage: PipelineStage
): Promise<void> {
  const at = new Date(ctx.now()).toISOString()
  const summary = `Opened stage ${stage.name}`
  let opened = false
  await ctx.deps.workstreams.mutate(wsId, (draft) => {
    const draftState =
      draft.pipelineRun?.id === runId ? draft.pipelineRun.stages[stage.id] : undefined
    if (!draftState || draftState.openedAt === null) {
      return
    }
    draft.activity.push({ at, kind: 'stage-opened', summary, subject: stage.id })
    opened = true
  })
  if (opened) {
    emitSignal(ctx, wsId, 'stage-opened', `${stage.id}:0`, summary, false)
  }
}

/**
 * Opens kind-specific stages. A Review stage opens through its own engine, or degrades to an
 * approval when no member is a local git checkout; 'standard' tells the caller to open it as usual.
 */
export async function openStageOfKind(
  ctx: PipelineRuntimeContext,
  workstream: Workstream,
  run: PipelineRun,
  stage: PipelineStage
): Promise<'standard' | 'handled'> {
  if (stage.kind !== 'review') {
    return 'standard'
  }
  if ((await resolveReviewTargets(ctx, workstream, run)).length === 0) {
    await openDegradedReview(ctx, workstream, run, stage)
    return 'handled'
  }
  await runReviewOpen(ctx, workstream.id, stage.id)
  await recordReviewOpened(ctx, workstream.id, run.id, stage)
  return 'handled'
}

/**
 * Restarts what a stopped host left half done: a task-graph stage gets a pass (running work whose
 * session is gone counts as returned there), a Review stage with no round re-runs its entry gate.
 */
export function resumeStageKind(ctx: PipelineRuntimeContext, wsId: string, stageId: string): void {
  const run = ctx.deps.workstreams.get(wsId).workstream.pipelineRun
  const stage = run?.definition.stages.find((candidate) => candidate.id === stageId)
  const state = run?.stages[stageId]
  if (stage?.kind === 'task-graph') {
    scheduleTaskGraphPass(ctx, wsId, stageId)
  } else if (stage?.kind === 'review' && state?.review && state.review.rounds.length === 0) {
    runInBackground(ctx, `review entry for ${stageId}`, () => runReviewOpen(ctx, wsId, stageId))
  }
}
