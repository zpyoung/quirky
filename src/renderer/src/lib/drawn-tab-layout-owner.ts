// Simulator and plugin panel tabs. The window draws the tab first (its view attaches to it by id);
// main records each open and close under the window's ids. Nothing to undo on any answer.

import type { Tab } from '../../../shared/tab-types'
import type { AppState } from '@/store/types'
import { recordLayoutApply } from '@/runtime/layout-apply-send'
import { drawnTabPlacement } from '@/runtime/layout-owner-drawn-tab-placement'

type DrawnTabState = Parameters<typeof recordLayoutApply>[0] &
  Pick<AppState, 'groupsByWorktree' | 'layoutByWorktree'>

/** A simulator or plugin tab the window just drew, placed where the window drew it. */
export function recordOpenedDrawnTabInLayoutOwner(state: DrawnTabState, tab: Tab): void {
  if (tab.contentType !== 'simulator' && tab.contentType !== 'plugin') {
    return
  }
  const placed = {
    tabId: tab.id,
    // Opened to the right: main makes the window's new split with the tab.
    ...drawnTabPlacement(state, tab.worktreeId, tab.groupId, tab.id),
    createdAt: tab.createdAt
  }
  recordLayoutApply(
    state,
    tab.worktreeId,
    tab.contentType === 'plugin'
      ? { type: 'openPluginTab', panelKey: tab.entityId, ...placed }
      : { type: 'openSimulatorTab', ...placed }
  )
}

/** A simulator or plugin tab the window just closed. */
export function recordClosedDrawnTabInLayoutOwner(
  state: DrawnTabState,
  tab: Pick<Tab, 'id' | 'worktreeId' | 'contentType'>
): void {
  if (tab.contentType === 'simulator' || tab.contentType === 'plugin') {
    recordLayoutApply(state, tab.worktreeId, { type: 'closeTabs', tabIds: [tab.id] })
  }
}
