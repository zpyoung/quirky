import { useAppStore } from '@/store'
import { runtimeEnvironmentIdWithLegacyFallbackUnlessTwin } from '@/lib/worktree-runtime-owner'
import { activateWebRuntimeSessionTab } from '@/runtime/web-runtime-session-tab-lifecycle'
import { isWebRuntimeSessionActive } from '@/runtime/web-runtime-session-environment'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-focus-intent'
import { browserWorkspaceHasRemoteOwner } from '@/runtime/remote-browser-tab-ownership'

/** The paired server that owns the workspace while this client mirrors it; null when this client runs it itself. */
function activeOwnerEnvironmentId(
  state: ReturnType<typeof useAppStore.getState>,
  worktreeId: string
): string | null {
  const environmentId = runtimeEnvironmentIdWithLegacyFallbackUnlessTwin(state, worktreeId)
  return environmentId && isWebRuntimeSessionActive(environmentId) ? environmentId : null
}

/**
 * Tells the paired server that owns `worktreeId` which tab and pane this client revealed, as a
 * tab-strip click does: the owner stores it as this client's selection and wakes a parked pane,
 * and a tab that has not reached this renderer yet is focused when it arrives.
 * Call after the local activation; navigating away before the tab arrives cancels that focus.
 * A workspace this client runs itself (local or SSH) needs no owner round trip.
 */
export function activateTerminalTabOnOwner(
  worktreeId: string,
  tabId: string,
  leafId: string | null
): void {
  const state = useAppStore.getState()
  const environmentId = activeOwnerEnvironmentId(state, worktreeId)
  if (!environmentId) {
    return
  }
  void activateWebRuntimeSessionTab({
    worktreeId,
    tabId,
    environmentId,
    leafId,
    expectedCurrentLocalTabId: resolveWebSessionVisibleTabId(state, worktreeId)
  })
}

/** A browser tab the owner hosts; its selection must follow local activation like a terminal's. */
export function activateBrowserTabOnOwner(
  worktreeId: string,
  unifiedTabId: string,
  browserWorkspaceId: string
): void {
  const state = useAppStore.getState()
  const environmentId = activeOwnerEnvironmentId(state, worktreeId)
  if (!environmentId || !browserWorkspaceHasRemoteOwner(state, browserWorkspaceId, environmentId)) {
    return
  }
  void activateWebRuntimeSessionTab({
    worktreeId,
    tabId: unifiedTabId,
    environmentId,
    // later local navigation cancels this deferred focus, as for terminals
    expectedCurrentLocalTabId: resolveWebSessionVisibleTabId(state, worktreeId)
  })
}
