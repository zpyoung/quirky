import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FLOATING_WORKSPACE_GUEST_CLOSE_EVENT,
  FLOATING_WORKSPACE_GUEST_SELECT_INDEX_EVENT
} from '@/lib/floating-workspace-guest-bridge'
import {
  mountCloseListener,
  type CloseFloatingItemListener,
  type RequestTabCloseListener,
  type SelectFloatingIndexListener
} from './ipc-events-close-routing-test-harness'

vi.mock('@/components/terminal/terminal-tab-actions', () => ({ closeTerminalTab: vi.fn() }))

async function mountTabClose(state: Record<string, unknown>) {
  const closeBrowserTab = vi.fn()
  const closeBrowserPage = vi.fn()
  const replyTabClose = vi.fn()
  const requestClose = await mountCloseListener<RequestTabCloseListener>((ref) => ({
    requestTabCloseListenerRef: ref,
    replyTabClose,
    getState: () => ({ closeBrowserTab, closeBrowserPage, ...state })
  }))
  return { requestClose, closeBrowserTab, closeBrowserPage, replyTabClose }
}

function workspacePages(...pageIds: string[]): Record<string, unknown> {
  return {
    'workspace-1': pageIds.map((id) => ({ id, workspaceId: 'workspace-1' }))
  }
}

// The floating-guest close receiver validates the source id still names a live floating
// browser tab, then re-dispatches a typed window event for the mounted panel.
function dispatchedEvents(type: string): CustomEvent[] {
  return vi
    .mocked(window.dispatchEvent)
    .mock.calls.map(([event]) => event as CustomEvent)
    .filter((event) => event.type === type)
}

async function closeFloatingSource(sourceId: string): Promise<CustomEvent[]> {
  const closeFloatingItem = await mountCloseListener<CloseFloatingItemListener>((ref) => ({
    closeFloatingItemListenerRef: ref,
    getState: () => ({
      browserTabsByWorktree: { 'global-floating-terminal': [{ id: 'workspace-1' }] },
      browserPagesByWorkspace: { 'workspace-1': [{ id: 'page-1' }] }
    })
  }))
  closeFloatingItem({ sourceId })
  return dispatchedEvents(FLOATING_WORKSPACE_GUEST_CLOSE_EVENT)
}

describe('useIpcEvents browser tab close routing', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('closes the active browser tab for the requested worktree when main does not provide a tab id', async () => {
    const tabs = await mountTabClose({
      activeBrowserTabId: 'workspace-global',
      activeBrowserTabIdByWorktree: { 'wt-1': 'workspace-global', 'wt-2': 'workspace-target' },
      browserTabsByWorktree: {
        'wt-1': [{ id: 'workspace-global' }],
        'wt-2': [{ id: 'workspace-target' }]
      }
    })

    tabs.requestClose({ requestId: 'req-1', tabId: null, worktreeId: 'wt-2' })

    expect(tabs.closeBrowserTab).toHaveBeenCalledWith('workspace-target')
    expect(tabs.closeBrowserPage).not.toHaveBeenCalled()
    expect(tabs.replyTabClose).toHaveBeenCalledWith({ requestId: 'req-1' })
  })

  it('closes only the requested browser page when a workspace has multiple pages', async () => {
    const tabs = await mountTabClose({
      browserPagesByWorkspace: workspacePages('page-1', 'page-2')
    })

    tabs.requestClose({ requestId: 'req-2', tabId: 'page-2' })

    expect(tabs.closeBrowserPage).toHaveBeenCalledWith('page-2')
    expect(tabs.closeBrowserTab).not.toHaveBeenCalled()
    expect(tabs.replyTabClose).toHaveBeenCalledWith({ requestId: 'req-2' })
  })

  it('rejects explicit unknown browser page ids instead of reporting success', async () => {
    const tabs = await mountTabClose({ browserPagesByWorkspace: workspacePages('page-1') })

    tabs.requestClose({ requestId: 'req-3', tabId: 'missing-page' })

    expect(tabs.closeBrowserPage).not.toHaveBeenCalled()
    expect(tabs.closeBrowserTab).not.toHaveBeenCalled()
    expect(tabs.replyTabClose).toHaveBeenCalledWith({
      requestId: 'req-3',
      code: 'browser_tab_not_found',
      error: 'Browser tab missing-page not found'
    })
  })

  // Main forwards the guest's page id, so the receiver must resolve it to the owning workspace id.
  it.each([
    { kind: 'page', sourceId: 'page-1' },
    { kind: 'workspace', sourceId: 'workspace-1' }
  ])(
    're-dispatches a floating-guest close for a live floating browser $kind source',
    async (row) => {
      const closeEvents = await closeFloatingSource(row.sourceId)

      expect(closeEvents).toHaveLength(1)
      expect(closeEvents[0].detail).toEqual({ sourceId: 'workspace-1' })
    }
  )

  it('ignores a floating-guest close for a stale/unknown source (no-op)', async () => {
    expect(await closeFloatingSource('already-closed')).toEqual([])
  })

  it('re-dispatches a floating-guest index select', async () => {
    const selectIndex = await mountCloseListener<SelectFloatingIndexListener>((ref) => ({
      selectFloatingIndexListenerRef: ref,
      getState: () => ({})
    }))

    selectIndex({ index: 2 })

    const selectEvents = dispatchedEvents(FLOATING_WORKSPACE_GUEST_SELECT_INDEX_EVENT)
    expect(selectEvents).toHaveLength(1)
    expect(selectEvents[0].detail).toEqual({ index: 2 })
  })
})
