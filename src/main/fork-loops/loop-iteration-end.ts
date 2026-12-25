import type {
  IterationEvidence,
  IterationPhase,
  LoopConfig
} from '../../shared/fork-loops/loop-types'
import type { IterationSettlement } from './iteration-observer'
import { interruptForStop } from './loop-agent-session'
import type { LoopPatch, StoredLoop } from './loop-database'
import type { LoopDriverPayment } from './loop-driver-payment'
import type { IterationContext, LoopDriverDeps } from './loop-driver-types'
import {
  gatherIterationEvidence,
  iterationEvidenceOf,
  logIteration,
  skippedWallClockTicks
} from './loop-iteration-evidence'
import type { LoopObjectiveRunner } from './loop-objective-runner'

/** What ending an iteration needs from the driver that ran it. */
export type IterationEndHost = {
  deps: LoopDriverDeps
  payment: Pick<LoopDriverPayment, 'beforeEnding' | 'end' | 'adopt'>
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
    settlement: IterationSettlement
    failure: string | undefined
    paneHandle: string | undefined
  }
): Promise<void> {
  const { ctx, settlement, failure, paneHandle } = attempt
  const { deps, signal } = host
  const { store, tools } = deps
  if (host.disposed() || settlement.kind === 'unverifiable') {
    return
  }
  const interruptError =
    settlement.kind === 'aborted' && host.stopsNow() && paneHandle
      ? await interruptForStop(deps.runtime, deps.inputAttribution, paneHandle, host.now)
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
  const measured = iterationEvidenceOf(gathered, ctx)
  await host.payment.beforeEnding(ctx, measured)
  if (host.disposed()) {
    return
  }
  const stopped = settlement.kind === 'aborted' || (gathered !== null && signal.aborted)
  const endedAt = host.now()
  const endReason = stopped ? 'stopped' : settlement.kind === 'crashed' ? 'crashed' : 'settled'
  const error =
    [failure ?? gathered?.error ?? ctx.error, interruptError].filter(Boolean).join('; ') || null
  const patch = {
    endedAt,
    endReason,
    ...measured,
    ...(gathered ? { outputTail: gathered.outputTail } : {}),
    error
  } as const
  const skippedTicks = skippedWallClockTicks(host.row(), ctx.startedAt, endedAt)
  const ended = { ctx, settlement, patch, skippedTicks }
  const paid = host.payment.end(ended)
  const evidence = paid ? { ...measured, ...paid } : measured
  if (!paid) {
    store.updateIteration(ctx.loop.id, ctx.n, ctx.attempt, patch)
  }
  const pending = host.objective.iterationEnded(
    ctx,
    evidence.treeAfter,
    settlement.kind === 'settled' ? settlement.lastAssistantMessage : undefined
  )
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
  host.accrue()
  host.commit(
    paid
      ? {}
      : {
          iterationsCompleted: endReason === 'settled' ? ctx.n : row.iterationsCompleted,
          costUsd: evidence.costUsd === null ? row.costUsd : (row.costUsd ?? 0) + evidence.costUsd,
          skippedTicks: row.skippedTicks + skippedTicks,
          nextIterationAt: null
        },
    null
  )
  if (!paid) {
    host.payment.adopt(ended)
  }
  await pending
  await logIteration(ctx, evidence, endReason, skippedTicks)
}
