import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { NeedsYouHostState } from './needs-you-host-state'

export type NeedsYouSlice = {
  /** Every host this window reads Needs you from, keyed by `hostKey`. */
  needsYouHosts: Readonly<Record<string, NeedsYouHostState>>
  setNeedsYouHost: (host: NeedsYouHostState) => void
  /** Drops hosts that are no longer paired. */
  retainNeedsYouHosts: (hostKeys: ReadonlySet<string>) => void
}

export const createNeedsYouSlice: StateCreator<AppState, [], [], NeedsYouSlice> = (set) => ({
  needsYouHosts: {},
  setNeedsYouHost: (host) =>
    set((state) => ({ needsYouHosts: { ...state.needsYouHosts, [host.hostKey]: host } })),
  retainNeedsYouHosts: (hostKeys) =>
    set((state) => {
      const kept = Object.entries(state.needsYouHosts).filter(([key]) => hostKeys.has(key))
      return kept.length === Object.keys(state.needsYouHosts).length
        ? state
        : { needsYouHosts: Object.fromEntries(kept) }
    })
})
