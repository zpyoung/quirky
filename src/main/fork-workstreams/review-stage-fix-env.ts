import type {
  FixPacketRecord,
  GateCacheEntry,
  ReviewRunState,
  ReviewStageConfig,
  TaskRunRecord
} from '../../shared/fork-workstreams/pipeline-stage-kinds-types'
import type {
  PipelineActivityKind,
  PipelineRun,
  PipelineStage,
  StageRunState
} from '../../shared/fork-workstreams/workstream-pipeline-types'
import type { Member, Workstream } from '../../shared/fork-workstreams/workstream-types'
import { lensRoundError, requireDraftStage } from './lens-round-locate'
import { emitSignal, type PipelineRuntimeContext } from './pipeline-context'
import type { runGateCommands } from './pipeline-gate-commands'
import { isLocalHostId } from './pipeline-git-readers'
import type { MemberKind, ScopedWorker } from './scoped-worker'

export type FixMemberTarget = {
  member: Member
  path: string
  kind: MemberKind
  branch: string | null
}

/** Everything one fix pass shares: who it runs for and the ports it acts through. */
export type FixEnv = {
  ctx: PipelineRuntimeContext
  wsId: string
  stageId: string
  runId: string
  worker: ScopedWorker
  targets: Map<string, FixMemberTarget>
  returnedSessionIds: ReadonlySet<string>
  commitsBetween: (repoPath: string, from: string, to: string) => Promise<string[]>
  runGate: typeof runGateCommands
}

export type FixView = {
  workstream: Workstream
  run: PipelineRun
  stage: PipelineStage
  state: StageRunState
  review: ReviewRunState
  config: ReviewStageConfig
}

/** A fix packet and where it sits: packet ids are only unique within their round. */
export type PacketRef = { round: number; packet: FixPacketRecord }

export function nowIso(ctx: PipelineRuntimeContext): string {
  return new Date(ctx.now()).toISOString()
}

/** The live stage view, or null when the pipeline moved on and the pass has nothing left to do. */
export function readFixView(env: FixEnv): FixView | null {
  const { workstream } = env.ctx.deps.workstreams.get(env.wsId)
  const run = workstream.pipelineRun
  const state = run?.stages[env.stageId]
  const stage = run?.definition.stages.find((candidate) => candidate.id === env.stageId)
  if (
    !run ||
    run.id !== env.runId ||
    run.status !== 'running' ||
    run.currentStageId !== env.stageId ||
    stage?.kind !== 'review' ||
    !stage.review ||
    !state?.review
  ) {
    return null
  }
  return { workstream, run, stage, state, review: state.review, config: stage.review }
}

export function listPackets(review: ReviewRunState): PacketRef[] {
  return review.rounds.flatMap((round) =>
    round.fixPackets.map((packet): PacketRef => ({ round: round.round, packet }))
  )
}

export function findPacket(review: ReviewRunState, ref: PacketRef): FixPacketRecord | null {
  return (
    review.rounds
      .find((round) => round.round === ref.round)
      ?.fixPackets.find((packet) => packet.id === ref.packet.id) ?? null
  )
}

export function packetKey(ref: PacketRef): string {
  return `r${ref.round}-${ref.packet.id}`
}

export function requireDraftReview(
  draft: Workstream,
  runId: string,
  stageId: string
): ReviewRunState {
  const review = requireDraftStage(draft, runId, stageId).review
  if (!review) {
    throw lensRoundError('review_stage_invalid', `Stage "${stageId}" has no review state.`)
  }
  return review
}

export function pushActivity(
  draft: Workstream,
  kind: PipelineActivityKind,
  summary: string,
  subject: string,
  at: string
): void {
  draft.activity.push({ at, kind, summary, subject })
}

export function mergeGateCache(draft: Workstream, updates: Record<string, GateCacheEntry>): void {
  if (draft.pipelineRun && Object.keys(updates).length > 0) {
    draft.pipelineRun.gateCache = { ...draft.pipelineRun.gateCache, ...updates }
  }
}

/** Local members only: remote members need the peer capability, which fix packets do not use. */
export async function resolveFixTargets(
  ctx: PipelineRuntimeContext,
  workstream: Workstream
): Promise<Map<string, FixMemberTarget>> {
  const targets = new Map<string, FixMemberTarget>()
  for (const member of workstream.members) {
    if (!isLocalHostId(member.hostId, workstream.ownerHostId)) {
      continue
    }
    const resolved = await ctx.deps.resolveLocalWorkspace(member.workspaceKey)
    if (resolved) {
      targets.set(member.workspaceKey, {
        member,
        path: resolved.path,
        kind: resolved.kind,
        branch: resolved.kind === 'git' ? resolved.branch : null
      })
    }
  }
  return targets
}

/**
 * Rewrites one packet's record inside a mutate that re-validates the run and stage. The change is
 * skipped, and false returned, when the packet no longer holds the status and session the caller saw.
 */
export async function commitPacket(
  env: FixEnv,
  ref: PacketRef,
  change: (record: TaskRunRecord) => TaskRunRecord,
  after?: (draft: Workstream, review: ReviewRunState, at: string) => void
): Promise<boolean> {
  const at = nowIso(env.ctx)
  const outcome = { applied: false }
  await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
    const review = requireDraftReview(draft, env.runId, env.stageId)
    const current = findPacket(review, ref)
    if (
      !current ||
      current.record.status !== ref.packet.record.status ||
      current.record.sessionId !== ref.packet.record.sessionId
    ) {
      return
    }
    current.record = change(current.record)
    after?.(draft, review, at)
    if (draft.pipelineRun) {
      draft.pipelineRun.updatedAt = at
    }
    outcome.applied = true
  })
  return outcome.applied
}

/** Stops a packet, keeping its worktree, and wakes the orchestrator with a per-attempt subject. */
export async function stopPacket(env: FixEnv, ref: PacketRef, reason: string): Promise<void> {
  const summary = `Fix packet ${ref.packet.id} stopped: ${reason}`
  const applied = await commitPacket(
    env,
    ref,
    (record) => ({ ...record, status: 'stopped', stopReason: reason, waitingForSlotSince: null }),
    (draft, _review, at) => pushActivity(draft, 'stage-task-stopped', summary, packetKey(ref), at)
  )
  if (applied) {
    emitSignal(
      env.ctx,
      env.wsId,
      'stage-task-stopped',
      `${env.stageId}:${packetKey(ref)}:a${ref.packet.record.attempt}:${env.ctx.now()}`,
      summary,
      false
    )
  }
}
