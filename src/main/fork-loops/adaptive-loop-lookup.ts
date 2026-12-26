import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopStore } from './loop-store'

export type AdaptiveLoopSource = {
  service: { get(loopId: string): LoopSnapshot | null }
  store: Pick<LoopStore, 'getLoop'>
}

/** The stored row of an adaptive loop. A Standard loop is refused with `only`. */
export function requireAdaptiveLoop(
  { service, store }: AdaptiveLoopSource,
  loopId: string,
  only: string
): StoredLoop {
  // opens the store and settles what an earlier process left behind
  service.get(loopId)
  const loop = store.getLoop(loopId)
  if (!loop) {
    throw new LoopStoreError('loop_not_found', `Loop ${loopId} not found`)
  }
  if (!loop.config.adaptive) {
    throw new LoopStoreError('loop_config_unsupported', only)
  }
  return loop
}
