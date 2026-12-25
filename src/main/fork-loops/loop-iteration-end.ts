import { isQueueItemScoped } from '../../shared/fork-loops/adaptive-evidence-groups'
import { unfinishedTaskMarker } from '../../shared/fork-loops/loop-decision-rules'
import type { IterationEndReason, LoopConfig } from '../../shared/fork-loops/loop-types'
import type { IterationSettlement } from './iteration-observer'
import type { LoopPatch, QueueItem, StoredLoop } from './loop-database'
import type { IterationContext } from './loop-driver-types'
import { iterationEvidenceOf, type GatheredEvidence } from './loop-iteration-evidence'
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
  settlement: IterationSettlement
  gathered: GatheredEvidence | null
  stopped: boolean
  endedAt: number
  errors: readonly (string | null | undefined)[]
}): { evidence: ReturnType<typeof iterationEvidenceOf>; endReason: IterationEndReason } {
  const { store, ctx, item, settlement, gathered } = args
  const evidence = iterationEvidenceOf(gathered, ctx)
  const endReason = args.stopped ? 'stopped' : settlement.kind === 'crashed' ? 'crashed' : 'settled'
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
