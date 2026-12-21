import type { AppState } from '@/store/types'

const rowIds = (state: AppState, keys: Iterable<string>): string[] =>
  [...keys].flatMap((key) => (state.tabsByWorktree[key] ?? []).map((tab) => tab.id))

/**
 * Ends what this window kept for terminal tabs main closed on its own (the CLI, a phone, a retired
 * worker): bindings, statuses, claims and resume records, which would otherwise start the agent
 * again. Main already stopped their terminals and recorded the close, so nothing is sent back.
 */
export function retireTabsFramesClosed(
  before: AppState,
  getState: () => AppState,
  drawnKeys: Iterable<string>
): void {
  const shownBefore = rowIds(before, drawnKeys)
  if (shownBefore.length === 0) {
    return
  }
  const after = getState()
  const held = new Set(rowIds(after, Object.keys(after.tabsByWorktree)))
  for (const tabId of shownBefore) {
    if (!held.has(tabId)) {
      getState().closeTab(tabId, {
        reason: 'cleanup',
        recordInteraction: false,
        captureRecentlyClosed: false,
        remoteCloseOwnedByHost: true,
        localPtyTeardownOwnedExternally: true
      })
    }
  }
}
