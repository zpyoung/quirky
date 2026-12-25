import type { LoopPatch, StoredLoop } from './loop-database'
import type { LoopStore } from './loop-store'

/** Stored at once: a restart or a lost send can end the turn, and that hides that someone asked. */
export function recordPauseRequest(store: Pick<LoopStore, 'updateLoop'>, loop: StoredLoop): void {
  if (loop.config.adaptive) {
    store.updateLoop(loop.id, { pauseRequested: true })
  }
}

export function resumePatch(store: Pick<LoopStore, 'listIterations'>, loop: StoredLoop): LoopPatch {
  const patch: LoopPatch = {
    state: 'running',
    pauseReason: null,
    pauseDetail: null,
    pauseRequested: false
  }
  if (loop.pauseReason === 'protected-path') {
    patch.reviewedHitsThrough =
      store.listIterations(loop.id, { limit: 1 }).at(-1)?.n ?? loop.reviewedHitsThrough
  }
  return patch
}
