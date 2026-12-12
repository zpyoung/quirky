import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { launchPendingFixPackets } from './fix-packet-launch'
import type { PipelineRuntimeContext } from './pipeline-context'
import { REVIEW_STAGE_DEPS } from './review-stage-ops'
import { evaluateReturned } from './review-stage-fix-evaluate'
import { listPackets, readFixView, resolveFixTargets, type FixEnv } from './review-stage-fix-env'
import { gateStep } from './review-stage-fix-gate'
import { mergeStep } from './review-stage-fix-merge'
import type { ScopedWorker } from './scoped-worker'
import { stageKindSeams } from './stage-kind-runtime'
import { scheduleReviewEvaluation } from './stage-kind-settle'

export type ReviewFixPassOptions = {
  /** Sessions the monitor saw end; a running packet is also returned when its session is gone. */
  returnedSessionIds?: ReadonlySet<string>
  commitsBetween?: FixEnv['commitsBetween']
}

type PassSlot = { pending: ReviewFixPassOptions | null; done: Promise<void> }

const NO_PASS_OPTIONS: ReviewFixPassOptions = {}
const NO_RETURNED_SESSIONS: ReadonlySet<string> = new Set()
const DEAD_PACKET_STATUSES: ReadonlySet<string> = new Set(['stopped', 'superseded', 'dropped'])
const slotsByContext = new WeakMap<PipelineRuntimeContext, Map<string, PassSlot>>()

/** Union of returned sessions; the later commit reader wins. */
function mergePassOptions(
  earlier: ReviewFixPassOptions,
  later: ReviewFixPassOptions
): ReviewFixPassOptions {
  const returned = new Set(earlier.returnedSessionIds)
  for (const sessionId of later.returnedSessionIds ?? []) {
    returned.add(sessionId)
  }
  const commitsBetween = later.commitsBetween ?? earlier.commitsBetween
  return { returnedSessionIds: returned, ...(commitsBetween ? { commitsBetween } : {}) }
}

async function gitCommitsBetween(repoPath: string, from: string, to: string): Promise<string[]> {
  try {
    const { stdout } = await gitExecFileAsync(['log', '-z', '--format=%H', `${from}..${to}`], {
      cwd: repoPath
    })
    return stdout.split('\0').filter((entry) => entry.length > 0)
  } catch {
    return []
  }
}

async function seedMembers(env: FixEnv): Promise<void> {
  const review = readFixView(env)?.review
  if (!review) {
    return
  }
  const unseeded = Object.keys(review.stageStartByMember).filter(
    (key) =>
      review.greenByMember[key] === undefined || review.integrationHeadByMember[key] === undefined
  )
  if (unseeded.length === 0) {
    return
  }
  await env.ctx.deps.workstreams.mutate(env.wsId, (draft) => {
    const draftRun = draft.pipelineRun
    const draftReview = draftRun?.stages[env.stageId]?.review
    if (!draftRun || draftRun.id !== env.runId || !draftReview) {
      return
    }
    for (const [memberKey, start] of Object.entries(draftReview.stageStartByMember)) {
      draftReview.greenByMember[memberKey] ??= start
      draftReview.integrationHeadByMember[memberKey] ??= start
    }
  })
}

/**
 * Wakes the round evaluation once the latest round's packets are all merged and gated, or stopped
 * and replaced. A stopped packet whose findings no live packet covers waits for the orchestrator.
 */
function evaluateWhenSettled(env: FixEnv): void {
  const round = readFixView(env)?.review.rounds.at(-1)
  if (!round?.rulingsComplete || round.fixPackets.length === 0) {
    return
  }
  const covered = new Set(
    round.fixPackets
      .filter((packet) => !DEAD_PACKET_STATUSES.has(packet.record.status))
      .flatMap((packet) => packet.findingIds)
  )
  const orphaned = round.fixPackets.some(
    (packet) =>
      packet.record.status === 'stopped' && packet.findingIds.some((id) => !covered.has(id))
  )
  if (!orphaned) {
    scheduleReviewEvaluation(env.ctx, env.wsId, env.stageId)
  }
}

async function passOnce(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  worker: ScopedWorker,
  options: ReviewFixPassOptions
): Promise<void> {
  const { workstream } = ctx.deps.workstreams.get(wsId)
  const run = workstream.pipelineRun
  if (!run || run.status !== 'running' || run.currentStageId !== stageId) {
    return
  }
  const env: FixEnv = {
    ctx,
    wsId,
    stageId,
    runId: run.id,
    worker,
    targets: await resolveFixTargets(ctx, workstream),
    returnedSessionIds: options.returnedSessionIds ?? NO_RETURNED_SESSIONS,
    commitsBetween: options.commitsBetween ?? gitCommitsBetween,
    runGate: (stageKindSeams(ctx).review ?? REVIEW_STAGE_DEPS).runGateCommands
  }
  const view = readFixView(env)
  if (!view || listPackets(view.review).length === 0) {
    return
  }
  await seedMembers(env)
  await evaluateReturned(env)
  const { halted } = await mergeStep(env)
  if (!halted) {
    await gateStep(env)
  }
  await launchPendingFixPackets(ctx, wsId, stageId, worker)
  evaluateWhenSettled(env)
}

/**
 * One fix-batch pass for a Review stage: audit returned fix packets, merge accepted ones onto
 * members at green, gate what merged, and wake the round evaluation once the batch is settled.
 * Passes for one stage never overlap; a call that arrives mid-pass queues exactly one more pass
 * with the options of every queued call merged, and resolves when that pass finishes.
 */
export async function runReviewFixPass(
  ctx: PipelineRuntimeContext,
  wsId: string,
  stageId: string,
  worker: ScopedWorker,
  options: ReviewFixPassOptions = NO_PASS_OPTIONS
): Promise<void> {
  const slots = slotsByContext.get(ctx) ?? new Map<string, PassSlot>()
  slotsByContext.set(ctx, slots)
  const key = `${wsId}:${stageId}`
  const queued = slots.get(key)
  if (queued) {
    queued.pending = queued.pending ? mergePassOptions(queued.pending, options) : options
    await queued.done
    return
  }
  const slot: PassSlot = { pending: null, done: Promise.resolve() }
  slots.set(key, slot)
  slot.done = (async () => {
    try {
      let next: ReviewFixPassOptions | null = options
      while (next) {
        await passOnce(ctx, wsId, stageId, worker, next)
        next = slot.pending
        slot.pending = null
      }
    } finally {
      slots.delete(key)
    }
  })()
  await slot.done
}
