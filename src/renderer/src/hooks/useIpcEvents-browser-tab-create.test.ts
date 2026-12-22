import { beforeEach, describe, expect, it, vi } from 'vitest'
import { buildStoreState } from './ipc-events-agent-status-store-test-fixtures'
import { mountIpcEvents } from './ipc-events-agent-status-window-test-fixtures'

type TabCreateRequest = {
  requestId: string
  worktreeId?: string | null
  browserPageId?: string
  url: string
  sessionProfileId?: string
}
type ActivateViewRequest = { worktreeId?: string | null; browserPageId?: string | null }

function browserWorkspace(id: string, pageId: string) {
  return { id, activePageId: pageId, pageIds: [pageId] }
}

describe('useIpcEvents browser tab create routing', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('leases the newly created browser page even when another page is active', async () => {
    const acquireBrowserAutomationVisibility = vi.fn(() => 'lease-new-page')
    const releaseBrowserAutomationVisibility = vi.fn()
    const replyTabCreate = vi.fn()
    const dispatchEvent = vi.fn()
    let requestTabCreate: ((data: TabCreateRequest) => void) | undefined
    let activateView: ((data: ActivateViewRequest) => void) | undefined
    const browserTabsByWorktree = {
      'wt-1': [browserWorkspace('workspace-active', 'page-active')],
      'wt-2': [browserWorkspace('workspace-detached', 'page-detached')]
    }
    const browserPagesByWorkspace: Record<string, { id: string; worktreeId: string }[]> = {
      'workspace-active': [{ id: 'page-active', worktreeId: 'wt-1' }],
      'workspace-detached': [{ id: 'page-detached', worktreeId: 'wt-2' }]
    }
    const createBrowserTab = vi.fn(
      (
        _worktreeId: string,
        _url: string,
        options: { activate?: boolean; browserPageId?: string }
      ) => {
        const pageId = options.browserPageId ?? 'page-new'
        const workspace = browserWorkspace('workspace-new', pageId)
        browserTabsByWorktree['wt-1'].push(workspace)
        browserPagesByWorkspace['workspace-new'] = [{ id: pageId, worktreeId: 'wt-1' }]
        expect(options.activate).toBe(false)
        return workspace
      }
    )
    const state = buildStoreState({
      sleepingAgentSessionsByPaneKey: {},
      updateBrowserPageState: vi.fn(),
      activeBrowserTabIdByWorktree: { 'wt-1': 'workspace-active' },
      browserTabsByWorktree,
      browserPagesByWorkspace,
      unifiedTabsByWorktree: {
        'wt-1': [
          {
            id: 'unified-active',
            groupId: 'group-1',
            contentType: 'browser',
            entityId: 'workspace-active'
          }
        ]
      },
      createBrowserTab
    })

    await mountIpcEvents(
      { getState: () => state },
      {
        mocks: () => {
          vi.doMock('@/components/browser-pane/host-guest/browser-automation-visibility', () => ({
            acquireBrowserAutomationVisibility,
            releaseBrowserAutomationVisibility
          }))
        },
        windowMembers: { dispatchEvent, setTimeout: vi.fn(() => 1), clearTimeout: vi.fn() },
        ui: {
          onRequestTabCreate: (listener: typeof requestTabCreate) => {
            requestTabCreate = listener
            return () => {}
          },
          replyTabCreate
        },
        browser: {
          onActivateView: (listener: typeof activateView) => {
            activateView = listener
            return () => {}
          }
        }
      }
    )

    requestTabCreate?.({
      requestId: 'req-create',
      worktreeId: 'wt-1',
      browserPageId: 'page-canonical',
      url: 'https://example.com'
    })

    expect(acquireBrowserAutomationVisibility).toHaveBeenCalledWith('page-canonical')
    expect(acquireBrowserAutomationVisibility).not.toHaveBeenCalledWith('page-active')
    expect(createBrowserTab).toHaveBeenCalledWith(
      'wt-1',
      'https://example.com',
      expect.objectContaining({ activate: false, browserPageId: 'page-canonical' })
    )
    expect(createBrowserTab.mock.calls[0]?.[2]).not.toHaveProperty('allowWindowClose')
    expect(replyTabCreate).toHaveBeenCalledWith({
      requestId: 'req-create',
      browserPageId: 'page-canonical'
    })
    expect(dispatchEvent).toHaveBeenCalled()
    expect(releaseBrowserAutomationVisibility).not.toHaveBeenCalled()

    acquireBrowserAutomationVisibility.mockClear()
    dispatchEvent.mockClear()

    activateView?.({ browserPageId: 'page-detached' })

    expect(acquireBrowserAutomationVisibility).toHaveBeenCalledWith('page-detached')
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { worktreeId: 'wt-2' } })
    )
  })
})
