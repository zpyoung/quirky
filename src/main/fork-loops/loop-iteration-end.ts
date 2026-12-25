import { isQueueItemScoped } from '../../shared/fork-loops/adaptive-evidence-groups'
import type { IterationEndReason, LoopConfig } from '../../shared/fork-loops/loop-types'
import type { IterationSettlement } from './iteration-observer'
import type { QueueItem } from './loop-database'
import type { IterationContext } from './loop-driver-types'
import { iterationEvidenceOf, type GatheredEvidence } from './loop-iteration-evidence'
import type { LoopStore } from './loop-store'

/**
 * Saves how an attempt ended and, when its turn settled, that its queue item is done. Synchronous,
 * so a quit cannot leave one recorded without the other.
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
    store.setQueueItemState(ctx.loop.id, item.id, 'done')
  }
  return { evidence, endReason }
}
