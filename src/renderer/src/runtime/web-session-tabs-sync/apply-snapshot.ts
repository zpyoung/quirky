import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/runtime-types'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '../local-structured-session-owner'
import type {
  WebSessionTabsBatchContext,
  WebSessionTabsSnapshotApplyOptions,
  WebSessionTabsSyncState
} from './state'
import { suppressE2eWebRuntimeBrowserSnapshot } from '../web-runtime-browser-creation-e2e-fault'
import { prepareWebSessionTabsSnapshotBase } from './apply-preparation-base'
import { prepareWebSessionTabsSnapshotBrowser } from './apply-preparation-browser'
import { prepareWebSessionTabsSnapshotUnified } from './apply-preparation-unified'
import { buildSessionTabsLayoutPatch } from '../session-tabs-layout-compat/session-tabs-layout-patch'
import { isFrameDrawnServerWorkspace } from './frame-drawn-server-workspaces'
import { buildFrameDrawnWorkspaceStatusPatch } from './frame-drawn-workspace-status-patch'
import { indexMirroredTerminalSurfaces } from './mirrored-terminal-handle-index'

/**
 * Applies one `session.tabs` snapshot: a streaming server's share is handles, statuses and page
 * content, and any other source's also goes through the layout compatibility boundary.
 */
export function applyWebSessionTabsSnapshotWithContext(
  state: WebSessionTabsSyncState,
  rawSnapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  now = Date.now(),
  batchContext?: WebSessionTabsBatchContext,
  options?: WebSessionTabsSnapshotApplyOptions
): WebSessionTabsSyncState | Partial<WebSessionTabsSyncState> {
  // Why: the floating panel is this machine's own, so only its local chat inventory may write it.
  const isLocalChatInventory =
    environmentId === LOCAL_STRUCTURED_SESSION_OWNER && options?.contentScope === 'agent-session'
  if (
    suppressE2eWebRuntimeBrowserSnapshot(rawSnapshot) ||
    (rawSnapshot.worktree === FLOATING_TERMINAL_WORKTREE_ID && !isLocalChatInventory)
  ) {
    return state
  }
  const worktreeId = rawSnapshot.worktree
  const previousSnapshotTabIds =
    options?.contentScope !== 'agent-session'
      ? indexMirroredTerminalSurfaces(environmentId, rawSnapshot)
      : null
  const frameDrawnPreviousTabIds =
    previousSnapshotTabIds && isFrameDrawnServerWorkspace(environmentId, worktreeId)
      ? previousSnapshotTabIds
      : null
  // A frame-drawn workspace still runs these stages for their intent and id-mapping ledgers; unbatched
  // so their discarded record copies never reach the batch's shared state.
  const base = prepareWebSessionTabsSnapshotBase(
    state,
    rawSnapshot,
    environmentId,
    worktreeId,
    now,
    frameDrawnPreviousTabIds ? undefined : batchContext,
    options
  )
  const browser = prepareWebSessionTabsSnapshotBrowser(base)
  const unified = prepareWebSessionTabsSnapshotUnified(browser)
  if (frameDrawnPreviousTabIds) {
    return buildFrameDrawnWorkspaceStatusPatch(
      state,
      base.snapshot,
      environmentId,
      worktreeId,
      frameDrawnPreviousTabIds,
      now,
      unified,
      batchContext
    )
  }
  return buildSessionTabsLayoutPatch(unified)
}
