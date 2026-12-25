// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserGuestIdentity } from '../../../shared/browser-guest-discard-protection'
import type { BrowserPage, BrowserWorkspace } from '../../../shared/browser-workspace-types'
import { useAppStore } from '../store'
import {
  destroyPersistentWebview,
  hasLiveBrowserGuest,
  registerPersistentWebview
} from './browser-pane/host-guest/webview-registry'
import { useTerminalBrowserRetention } from './use-terminal-browser-retention'
import type { TerminalParkingFoundation } from './use-terminal-parking-foundation'

const WORKTREE_NUMBERS = [1, 2, 3, 4, 5, 6, 7]
const WORKTREE_IDS = WORKTREE_NUMBERS.map((number) => `wt-${number}`)

type ProtectionRequest = PromiseWithResolvers<string[]> & { guests: BrowserGuestIdentity[] }
let requests: ProtectionRequest[] = []

function browserFields(id: string, worktreeId: string) {
  return {
    id,
    worktreeId,
    url: 'https://example.internal/',
    title: id,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1
  }
}

function registerGuest(pageId: string, webContentsId: number): void {
  const webview = document.createElement('webview')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the registry and hook use only DOM members and the guest id.
  const guest = Object.assign(webview, {
    getWebContentsId: () => webContentsId
  }) as unknown as Electron.WebviewTag
  registerPersistentWebview(pageId, guest)
}

function openPage(number: number): { tab: BrowserWorkspace; page: BrowserPage } {
  const worktreeId = `wt-${number}`
  const pageId = `page-${number}`
  const tabId = `tab-${number}`
  registerGuest(pageId, 100 + number)
  return {
    tab: {
      ...browserFields(tabId, worktreeId),
      label: tabId,
      sessionProfileId: null,
      pageIds: [pageId],
      activePageId: pageId
    },
    page: { ...browserFields(pageId, worktreeId), workspaceId: tabId }
  }
}

/** Shows wt-7 after wt-1 through wt-6, so wt-1 and wt-2 are past the four-worktree budget. */
function renderRetention() {
  const stableController = {
    browserGuestRetentionBudgetEnabled: true,
    browserGuestRetentionRevision: 0,
    browserGuestWorktreeRecencyRef: { current: WORKTREE_IDS.slice(0, 6).toReversed() },
    mountedWorktreeIdsRef: { current: new Set(WORKTREE_IDS) },
    setBrowserGuestRetentionRevision: () => {},
    workspaceSurfaceIds: WORKTREE_IDS,
    workspaceSurfaceIdSet: new Set(WORKTREE_IDS)
  }
  return renderHook(
    ({ renderedActiveWorktreeId }) =>
      useTerminalBrowserRetention(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the fields stubbed above.
        { ...stableController, renderedActiveWorktreeId } as unknown as TerminalParkingFoundation
      ),
    { initialProps: { renderedActiveWorktreeId: 'wt-7' } }
  )
}

async function answer(request: ProtectionRequest, protectedPageIds: string[]): Promise<void> {
  await act(async () => {
    request.resolve(protectedPageIds)
    await request.promise
  })
}

describe('useTerminalBrowserRetention worktree budget', () => {
  beforeEach(() => {
    requests = []
    vi.stubGlobal('api', {
      browser: {
        onDownloadRequested: () => () => {},
        onDownloadFinished: () => () => {},
        unregisterGuest: () => Promise.resolve(),
        listEvictionProtectedGuests: (guests: BrowserGuestIdentity[]) => {
          const request = { ...Promise.withResolvers<string[]>(), guests }
          requests.push(request)
          return request.promise
        }
      }
    })
    const opened = WORKTREE_NUMBERS.map(openPage)
    useAppStore.setState({
      browserTabsByWorktree: Object.fromEntries(opened.map(({ tab }) => [tab.worktreeId, [tab]])),
      browserPagesByWorkspace: Object.fromEntries(
        opened.map(({ page }) => [page.workspaceId, [page]])
      )
    })
  })

  afterEach(() => {
    cleanup()
    for (const number of WORKTREE_NUMBERS) {
      void destroyPersistentWebview(`page-${number}`)
    }
    useAppStore.setState({ browserTabsByWorktree: {}, browserPagesByWorkspace: {} })
    vi.unstubAllGlobals()
  })

  it('keeps an over-budget page that would lose state and evicts the other one', async () => {
    renderRetention()
    expect(requests.map(({ guests }) => guests)).toEqual([
      [
        { browserPageId: 'page-2', webContentsId: 102 },
        { browserPageId: 'page-1', webContentsId: 101 }
      ]
    ])

    await answer(requests[0], ['page-1'])

    expect(hasLiveBrowserGuest('page-1')).toBe(true)
    expect(hasLiveBrowserGuest('page-2')).toBe(false)
    expect(hasLiveBrowserGuest('page-3')).toBe(true)
  })

  it('does not evict a worktree that was activated while main was checking it', async () => {
    const { rerender } = renderRetention()
    rerender({ renderedActiveWorktreeId: 'wt-1' })

    await answer(requests[0], [])
    expect(hasLiveBrowserGuest('page-1')).toBe(true)

    await answer(requests[1], [])
    expect(hasLiveBrowserGuest('page-1')).toBe(true)
    expect(hasLiveBrowserGuest('page-2')).toBe(false)
  })

  it('does not evict a page whose guest was replaced while main was checking it', async () => {
    renderRetention()
    void destroyPersistentWebview('page-1')
    registerGuest('page-1', 201)

    await answer(requests[0], [])

    expect(hasLiveBrowserGuest('page-1')).toBe(true)
    expect(hasLiveBrowserGuest('page-2')).toBe(false)
  })

  it('keeps every page when main cannot answer', async () => {
    renderRetention()

    await act(async () => {
      requests[0].reject(new Error('no answer'))
      await requests[0].promise.catch(() => {})
    })

    expect(hasLiveBrowserGuest('page-1')).toBe(true)
    expect(hasLiveBrowserGuest('page-2')).toBe(true)
  })
})
