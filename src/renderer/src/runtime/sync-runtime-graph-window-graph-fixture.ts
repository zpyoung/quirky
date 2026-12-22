import { vi } from 'vitest'
import { setRuntimeGraphStoreStateGetter, setRuntimeGraphSyncEnabled } from './sync-runtime-graph'
import { makeGraphState } from './sync-runtime-graph-test-harness'
import type { AppState } from '../store/types'

/** Runs graph sync over `getState` with fake timers and `syncWindowGraph` as the IPC sink. */
export function startGraphSync(getState: () => AppState, syncWindowGraph: unknown): void {
  vi.useFakeTimers()
  vi.stubGlobal('window', { api: { runtime: { syncWindowGraph } } })
  vi.stubGlobal('HTMLElement', class HTMLElement {})
  setRuntimeGraphStoreStateGetter(getState)
  setRuntimeGraphSyncEnabled(true)
}

export function stopGraphSync(): void {
  setRuntimeGraphSyncEnabled(false)
  setRuntimeGraphStoreStateGetter(null)
  vi.useRealTimers()
  vi.unstubAllGlobals()
}

export async function flushGraphSync(): Promise<void> {
  await vi.advanceTimersByTimeAsync(20)
  await Promise.resolve()
  await Promise.resolve()
}

/** An empty store, plus the group layout slice the window graph reads. */
export function emptyGraphState(overrides: Parameters<typeof makeGraphState>[0] = {}): AppState {
  return makeGraphState({ layoutByWorktree: {}, ...overrides })
}
