import { selectWorkstreamHostEnvironmentIds, type WorkstreamsSlice } from './workstreams-slice'
import { getWorkstreamsBridge } from './workstreams-bridge-access'
import type { AppState } from '@/store/types'

type WorkstreamsStoreState = Pick<WorkstreamsSlice, 'hydrateWorkstreams' | 'applyWorkstream'> &
  Partial<Pick<WorkstreamsSlice, 'sweepOrchestratorTabs' | 'hydratePipelines'>> &
  Partial<
    Pick<AppState, 'runtimeEnvironments' | 'runtimeStatusByEnvironmentId' | 'unifiedTabsByWorktree'>
  >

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
 * this wiring runs). Tab changes re-run the stale orchestrator tab sweep, since the replacement
 * chat tab can open after the restart is applied.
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
    if (typeof bridge.onPipelinesChanged === 'function') {
      unsubscribes.push(
        bridge.onPipelinesChanged(() => {
          void store.getState().hydratePipelines?.()
        })
      )
    }
  }
  let hostSignature = pairedHostSignature(initial)
  let seenTabs = initial.unifiedTabsByWorktree
  if (store.subscribe) {
    unsubscribes.push(
      store.subscribe((state) => {
        if (state.unifiedTabsByWorktree !== seenTabs) {
          seenTabs = state.unifiedTabsByWorktree
          state.sweepOrchestratorTabs?.()
        }
        const next = pairedHostSignature(state)
        if (next !== hostSignature) {
          hostSignature = next
          void state.hydrateWorkstreams()
        }
      })
    )
  }
  void initial.hydrateWorkstreams()
  void initial.hydratePipelines?.()
  return () => {
    for (const unsubscribe of unsubscribes) {
      unsubscribe()
    }
  }
}
