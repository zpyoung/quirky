import type { LoopPatch, StoredIteration, StoredLoop } from './loop-database'
import type { LoopStore } from './loop-store'

/** Stored at once: a restart or a lost send can end the turn, and that hides that someone asked. */
export function recordPauseRequest(store: Pick<LoopStore, 'updateLoop'>, loop: StoredLoop): void {
  if (loop.config.adaptive) {
    store.updateLoop(loop.id, { pauseRequested: true })
  }
}

/** The attempt whose workspace a person approves by resuming after a protected path was touched. */
export function reviewedAttempt(
  store: Pick<LoopStore, 'listIterations'>,
  loop: StoredLoop
): StoredIteration | null {
  return loop.pauseReason === 'protected-path'
    ? (store.listIterations(loop.id, { limit: 1 }).at(-1) ?? null)
    : null
}

export function resumePatch(reviewed: StoredIteration | null): LoopPatch {
  return {
    state: 'running',
    pauseReason: null,
    pauseDetail: null,
    pauseRequested: false,
    ...(reviewed ? { reviewedHitsThrough: reviewed.n } : {})
  }
}
