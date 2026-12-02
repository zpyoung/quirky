import { selectWorkstreamHostEnvironmentIds, type WorkstreamsSlice } from './workstreams-slice'
import { getWorkstreamsBridge } from './workstreams-bridge-access'
import type { AppState } from '@/store/types'

type WorkstreamsStoreState = Pick<WorkstreamsSlice, 'hydrateWorkstreams' | 'applyWorkstream'> &
  Partial<Pick<AppState, 'runtimeEnvironments' | 'runtimeStatusByEnvironmentId'>>

type WorkstreamsStore = {
  getState: () => WorkstreamsStoreState
  subscribe?: (listener: (state: WorkstreamsStoreState) => void) => () => void
}

function pairedHostSignature(state: WorkstreamsStoreState): string {
  const { runtimeEnvironments, runtimeStatusByEnvironmentId } = state
  return runtimeEnvironments && runtimeStatusByEnvironmentId
    ? selectWorkstreamHostEnvironmentIds({
        runtimeEnvironments,
        runtimeStatusByEnvironmentId
      }).join('\n')
    : ''
}

/**
 * Seeds from `list`, refetches each workstream main reports as changed, and re-seeds when the set
 * of paired hosts that advertise workstreams changes (the catalog and host statuses load after
 * this wiring runs).
 */
export function wireWorkstreamsIpcEvents(store: WorkstreamsStore): () => void {
  const initial = store.getState()
  if (
    typeof initial.hydrateWorkstreams !== 'function' ||
    typeof initial.applyWorkstream !== 'function'
  ) {
    return () => {}
  }
  const unsubscribes: (() => void)[] = []
  const bridge = getWorkstreamsBridge()
  if (bridge) {
    unsubscribes.push(
      bridge.onChanged(({ id }) => {
        void store.getState().applyWorkstream(id)
      })
    )
  }
  let hostSignature = pairedHostSignature(initial)
  if (store.subscribe) {
    unsubscribes.push(
      store.subscribe((state) => {
        const next = pairedHostSignature(state)
        if (next !== hostSignature) {
          hostSignature = next
          void state.hydrateWorkstreams()
        }
      })
    )
  }
  void initial.hydrateWorkstreams()
  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe()
    }
  }
}
