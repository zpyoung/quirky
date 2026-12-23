// The one boundary between `session.tabs` and this window's tabs, groups, pane trees and selection.
// Only two sources still draw a layout from it: a paired server too old to stream one
// (`layout.intents.v1`), and this machine's structured chat inventory. Every other host's layout
// comes from its layout stream, so nothing outside this folder may write layout from `session.tabs`.

import type { prepareWebSessionTabsSnapshotUnified } from '../web-session-tabs-sync/apply-preparation-unified'
import { applyBrowserRecordUpdates } from '../web-session-tabs-sync/apply-browser-records'
import type { WebSessionTabsSyncState } from '../web-session-tabs-sync/state'
import { applyActiveStateUpdates } from './apply-active-state'
import { buildWebSessionTabsFinalPatch } from './apply-final-patch'
import { prepareWebSessionTabsSnapshotGroups } from './apply-preparation-groups'
import { applyTerminalRecordUpdates } from './apply-terminal-records'
import { applyWorktreeRecordUpdates } from './apply-worktree-records'

/** One prepared `session.tabs` snapshot as the layout, records and selection it describes. */
export function buildSessionTabsLayoutPatch(
  prepared: ReturnType<typeof prepareWebSessionTabsSnapshotUnified>
): WebSessionTabsSyncState | Partial<WebSessionTabsSyncState> {
  const terminalRecords = applyTerminalRecordUpdates(prepareWebSessionTabsSnapshotGroups(prepared))
  const worktreeRecords = applyWorktreeRecordUpdates(applyBrowserRecordUpdates(terminalRecords))
  return buildWebSessionTabsFinalPatch(applyActiveStateUpdates(worktreeRecords))
}
