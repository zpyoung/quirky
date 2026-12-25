import type { IterationEvidence, IterationPhase } from '../../shared/fork-loops/loop-types'
import type { IterationSettlement } from './iteration-observer'
import { interruptForStop } from './loop-agent-session'
import type { IterationPatch } from './loop-database'
import type { IterationContext, LoopDriverDeps } from './loop-driver-types'
import { gatherIterationEvidence, iterationEvidenceOf } from './loop-iteration-evidence'

export type EndedIteration = {
  /** What to store on the iteration's row. */
  patch: IterationPatch & { endedAt: number }
  evidence: ReturnType<typeof iterationEvidenceOf>
  latest: IterationEvidence
  lastAssistantMessage: string | undefined
}

/**
 * Ends one attempt: interrupts a turn the user stopped, gathers the evidence of a settled one and
 * describes the result. Writes nothing to the store. Null when the driver was disposed meanwhile, so
 * that the next launch reconciles the open iteration.
 */
export async function collectIterationEnding(args: {
  deps: LoopDriverDeps
  ctx: IterationContext
  settlement: IterationSettlement
  failure?: string
  paneHandle?: string
  signal: AbortSignal
  now(): number
  isStoppingNow(): boolean
  isDisposed(): boolean
  onPhase(phase: IterationPhase): void
}): Promise<EndedIteration | null> {
  const { deps, ctx, settlement, paneHandle, signal, now } = args
  if (args.isDisposed() || settlement.kind === 'unverifiable') {
    return null
  }
  const { tools } = deps
  const interruptError =
    settlement.kind === 'aborted' && args.isStoppingNow() && paneHandle
      ? await interruptForStop(deps.runtime, deps.inputAttribution, paneHandle, now)
      : null
  if (args.isDisposed()) {
    return null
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
          onPhase: args.onPhase
        })
      : null
  if (args.isDisposed()) {
    return null
  }
  const stopped = settlement.kind === 'aborted' || (gathered !== null && signal.aborted)
  const endedAt = now()
  const evidence = iterationEvidenceOf(gathered, ctx)
  const endReason = stopped ? 'stopped' : settlement.kind === 'crashed' ? 'crashed' : 'settled'
  const error =
    [args.failure ?? gathered?.error ?? ctx.error, interruptError].filter(Boolean).join('; ') ||
    null
  const patch = {
    endedAt,
    endReason,
    ...evidence,
    ...(gathered ? { outputTail: gathered.outputTail } : {}),
    error
  } as const
  return {
    patch,
    evidence,
    lastAssistantMessage:
      settlement.kind === 'settled' ? settlement.lastAssistantMessage : undefined,
    latest: {
      n: ctx.n,
      attempt: ctx.attempt,
      startedAt: ctx.startedAt,
      endedAt,
      endReason,
      ...evidence,
      settlement: stopped ? 'aborted' : settlement.kind,
      usageLimit: stopped ? null : tools.readUsageLimit(ctx.loop.agent)
    }
  }
}
