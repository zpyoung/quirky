import { isQueueItemScoped } from '../../shared/fork-loops/adaptive-evidence-groups'
import { unfinishedTaskMarker } from '../../shared/fork-loops/loop-decision-rules'
import type {
  IterationEndReason,
  IterationEvidence,
  IterationPhase,
  LoopConfig
} from '../../shared/fork-loops/loop-types'
import { interruptForStop } from './loop-agent-session'
import type { LoopPatch, QueueItem, StoredLoop } from './loop-database'
import type { IterationContext, LoopDriverDeps } from './loop-driver-types'
import {
  gatherIterationEvidence,
  iterationEndReason,
  iterationEvidenceOf,
  logIteration,
  skippedWallClockTicks,
  type GatheredEvidence
} from './loop-iteration-evidence'
import type { IterationOutcome } from './loop-iteration-prompt'
import type { LoopObjectiveRunner } from './loop-objective-runner'
import type { LoopStore } from './loop-store'

/**
 * Saves how an attempt ended and, when its turn settled, whether its queue item is done or still
 * to do because the agent was blocked or asked something. Synchronous, so a quit cannot leave one
 * recorded without the other.
 */
export function recordIterationEnd(args: {
  store: LoopStore
  ctx: IterationContext
  item: QueueItem | null
  /** The loop's config now, which an edit may have changed since the attempt started. */
  config: LoopConfig
  settlement: IterationOutcome
  gathered: GatheredEvidence | null
  stopped: boolean
  endedAt: number
  errors: readonly (string | null | undefined)[]
}): { evidence: ReturnType<typeof iterationEvidenceOf>; endReason: IterationEndReason } {
  const { store, ctx, item, settlement, gathered } = args
  const evidence = iterationEvidenceOf(gathered, ctx)
  const endReason = iterationEndReason(settlement, args.stopped)
  store.updateIteration(ctx.loop.id, ctx.n, ctx.attempt, {
    endedAt: args.endedAt,
    endReason,
    ...evidence,
    ...(gathered ? { outputTail: gathered.outputTail } : {}),
    error: args.errors.filter(Boolean).join('; ') || null
  })
  // an item whose evidence is its own stays in flight until that evidence passes
  if (item && settlement.kind === 'settled' && !isQueueItemScoped(args.config)) {
    // pending, not in-flight, so the paused user can still reword or remove it
    store.setQueueItemState(
      ctx.loop.id,
      item.id,
      unfinishedTaskMarker(evidence) ? 'pending' : 'done'
    )
  }
  return { evidence, endReason }
}

/** What ending an iteration needs from the driver that ran it. */
export type IterationEndHost = {
  deps: LoopDriverDeps
  objective: Pick<LoopObjectiveRunner, 'iterationEnded'>
  /** The iteration's own signal, aborted by a stop-now or a shutdown. */
  signal: AbortSignal
  disposed(): boolean
  stopsNow(): boolean
  now(): number
  row(): StoredLoop
  accrue(): void
  commit(patch: LoopPatch, phase?: IterationPhase | null): StoredLoop
  /** Hands over the evidence the next decision reads, and the done signal it was taken under. */
  judgeNext(latest: IterationEvidence, done: LoopConfig['done']): void
}

/**
 * Ends one attempt: gathers its evidence, files it, then charges the loop and publishes. A shutdown
 * part-way leaves the row open, which the next launch closes as interrupted.
 */
export async function endIteration(
  host: IterationEndHost,
  attempt: {
    ctx: IterationContext
    settlement: IterationOutcome
    failure: string | undefined
    paneHandle: string | undefined
    item: QueueItem | null
  }
): Promise<void> {
  const { ctx, settlement, failure, paneHandle, item } = attempt
  const { deps, signal } = host
  const { store, tools } = deps
  if (host.disposed() || settlement.kind === 'unverifiable') {
    return
  }
  const interruptError =
    settlement.kind === 'aborted' && host.stopsNow() && paneHandle
      ? await interruptForStop(deps, paneHandle, host.now)
      : null
  if (host.disposed()) {
    return
  }
  const gathered =
    settlement.kind === 'settled'
      ? await gatherIterationEvidence({
          ctx,
          tools,
          runtime: deps.runtime,
          paneHandle,
          settlement,
          signal,
          onPhase: (phase) => host.commit({}, phase)
        })
      : null
  if (host.disposed()) {
    return
  }
  const stopped = settlement.kind === 'aborted' || (gathered !== null && signal.aborted)
  const endedAt = host.now()
  const { evidence, endReason } = recordIterationEnd({
    store,
    ctx,
    item,
    config: host.row().config,
    settlement,
    gathered,
    stopped,
    endedAt,
    errors: [failure ?? gathered?.error ?? ctx.error, interruptError]
  })
  const { ptyId } = ctx.loop
  const hasExited = (): boolean =>
    ptyId !== null && deps.runtime.getPtyLivenessVerdict?.(ptyId)?.status === 'exited'
  const pending = host.objective.iterationEnded(ctx, {
    agentDone: endReason !== 'interrupted' && (interruptError === null || hasExited()),
    treeAfter: evidence.treeAfter,
    lastAssistantMessage:
      settlement.kind === 'settled' ? settlement.lastAssistantMessage : undefined
  })
  const usageLimit = stopped ? null : tools.readUsageLimit(ctx.loop.agent)
  host.judgeNext(
    {
      n: ctx.n,
      attempt: ctx.attempt,
      startedAt: ctx.startedAt,
      endedAt,
      endReason,
      ...evidence,
      settlement: stopped ? 'aborted' : settlement.kind,
      usageLimit
    },
    ctx.loop.config.done
  )
  const row = host.row()
  const skippedTicks = skippedWallClockTicks(row, ctx.startedAt, endedAt)
  host.accrue()
  host.commit(
    loopTotalsAfter(row, { n: ctx.n, endReason, costUsd: evidence.costUsd, skippedTicks }),
    null
  )
  await pending
  await logIteration(ctx, evidence, endReason, skippedTicks)
}

/** The loop's running totals once an attempt has ended; only a settled one counts as completed. */
export function loopTotalsAfter(
  row: Pick<StoredLoop, 'iterationsCompleted' | 'costUsd' | 'skippedTicks'>,
  ended: { n: number; endReason: IterationEndReason; costUsd: number | null; skippedTicks: number }
): LoopPatch {
  return {
    iterationsCompleted: ended.endReason === 'settled' ? ended.n : row.iterationsCompleted,
    costUsd: ended.costUsd === null ? row.costUsd : (row.costUsd ?? 0) + ended.costUsd,
    skippedTicks: row.skippedTicks + ended.skippedTicks,
    nextIterationAt: null
  }
}
