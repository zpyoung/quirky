import { probeGuards } from './workflow-branch-guard'
import { replayChangeLog } from './workflow-change-log-replay'
import { pollActiveSteps } from './workflow-completion'
import type { DetectionDeps } from './workflow-detection'
import {
  META_LAST_TICK,
  SYSTEM_ORIGIN,
  errorText,
  setMeta,
  writeTx,
  type EngineContext
} from './workflow-engine-context'
import { reconcileSteps } from './workflow-launch-reconcile'
import { deleteExpiredReservations } from './workflow-reservations'
import { drainQueue, reresolveOffers } from './workflow-start-gates'
import { detectTimeCrossings } from './workflow-time-crossings'
import { evaluateWaits } from './workflow-waits'

export const TICK_INTERVAL_MS = 60_000

/** Bookkeeping the tick keeps between runs: how often each change-log row has failed to replay. */
export type TickState = { replayFailures: Map<number, number> }

async function stage(ctx: EngineContext, name: string, run: () => unknown): Promise<void> {
  try {
    await run()
  } catch (error) {
    ctx.log(`tick stage "${name}" failed: ${errorText(error)}`, error)
  }
}

/**
 * One pass of the periodic work, in order: replay the change log, reconcile launching steps,
 * poll active work, probe branch guards and waits, detect time crossings, drain the queue,
 * re-resolve plans waiting for approval, and delete expired manual reservations. Each stage is
 * wrapped so one failure does not stop the others.
 */
export async function runTick(
  ctx: EngineContext,
  deps: DetectionDeps,
  state: TickState
): Promise<void> {
  await stage(ctx, 'replay', () => replayChangeLog(ctx, deps, state.replayFailures))
  await stage(ctx, 'reconcile', () => reconcileSteps(ctx, ['launching', 'reconciling']))
  await stage(ctx, 'poll', () => pollActiveSteps(ctx))
  await stage(ctx, 'guards', () => probeGuards(ctx))
  await stage(ctx, 'waits', () => evaluateWaits(ctx))
  await stage(ctx, 'time', () =>
    writeTx(ctx, SYSTEM_ORIGIN, (scope) => detectTimeCrossings(scope, deps))
  )
  await stage(ctx, 'queue', () => drainQueue(ctx))
  await stage(ctx, 'plans', () => reresolveOffers(ctx))
  await stage(ctx, 'reservations', () =>
    writeTx(ctx, SYSTEM_ORIGIN, (scope) => {
      deleteExpiredReservations(scope)
      setMeta(scope, META_LAST_TICK, String(scope.now))
    })
  )
}
