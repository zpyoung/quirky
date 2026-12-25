// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { BrowserTabCreateRequest } from '../../../../shared/browser-tab-create-request'

const mocks = vi.hoisted(() => {
  const listeners: { createListener: ((data: BrowserTabCreateRequest) => void) | null } = {
    createListener: null
  }
  return { ...listeners, getState: vi.fn(), replyTabCreate: vi.fn(), acquireLease: vi.fn() }
})

vi.mock('@/components/browser-pane/host-guest/webview-registry', () => ({
  destroyPersistentWebview: vi.fn()
}))
vi.mock('../../store', () => ({ useAppStore: { getState: mocks.getState } }))
vi.mock('./browser-automation-bootstrap-lease', () => ({
  acquireBrowserAutomationBootstrapLease: mocks.acquireLease
}))

import { registerBrowserRequestIpcBridge } from './browser-request-ipc-bridge'

const WT = 'repo::/Users/me/app'
const OTHER = 'repo::/Users/me/other'
const URL_A = 'https://example.com/a'
const URL_B = 'https://example.com/b'

type Page = {
  id: string
  worktreeId: string
  url: string
  browserRuntimeEnvironmentId: string | null
  sessionProfileId?: string
  docLocation?: { filePath: string }
}
type CreateTab = (
  worktreeId: string,
  url: string,
  options: { browserPageId?: string; activate: boolean }
) => { id: string }

/** A window's browser tabs, where a tab opened by one request is there for the next. */
function openTabs() {
  const browserTabsByWorktree: Record<string, { id: string }[]> = {}
  const browserPagesByWorkspace: Record<string, Page[]> = {}
  const remoteBrowserPageHandlesByPageId: Record<string, { environmentId: string }> = {}
  const state = {
    activeWorktreeId: OTHER,
    repos: [],
    worktreesByRepo: {},
    browserTabsByWorktree,
    browserPagesByWorkspace,
    remoteBrowserPageHandlesByPageId,
    activeBrowserTabIdByWorktree: {},
    unifiedTabsByWorktree: {},
    createBrowserTab: vi.fn<CreateTab>((worktreeId, url, { browserPageId }) =>
      add(browserPageId ?? 'minted-page', { worktreeId, url })
    )
  }
  function add(id: string, page: Partial<Page> = {}) {
    const worktreeId = page.worktreeId ?? WT
    const workspace = { id: `tab-of-${id}` }
    state.browserTabsByWorktree[worktreeId] = [
      ...(state.browserTabsByWorktree[worktreeId] ?? []),
      workspace
    ]
    state.browserPagesByWorkspace[workspace.id] = [
      { id, worktreeId, url: URL_A, browserRuntimeEnvironmentId: null, ...page }
    ]
    return workspace
  }
  return { state, add }
}

let tabs: ReturnType<typeof openTabs>

const ask = (request: Partial<BrowserTabCreateRequest> = {}) => {
  mocks.createListener?.({
    requestId: 'request',
    worktreeId: WT,
    url: URL_A,
    reuse: { create: true },
    ...request
  })
  return mocks.replyTabCreate.mock.lastCall?.[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ui: {
        onRequestTabCreate: (listener: typeof mocks.createListener) => {
          mocks.createListener = listener
          return () => {}
        },
        replyTabCreate: mocks.replyTabCreate,
        onRequestRemoteCliBrowserScope: () => () => {},
        onRequestTabSetProfile: () => () => {},
        onRequestTabClose: () => () => {}
      }
    }
  })
  tabs = openTabs()
  mocks.getState.mockReturnValue(tabs.state)
  registerBrowserRequestIpcBridge([])
})

it('opens a page in the background, and answers the same page when asked again', () => {
  const opened = { requestId: 'request', browserPageId: 'mine', found: 'opened' }
  expect(ask({ browserPageId: 'mine' })).toEqual(opened)
  expect(tabs.state.createBrowserTab).toHaveBeenCalledExactlyOnceWith(
    WT,
    URL_A,
    expect.objectContaining({ browserPageId: 'mine', activate: false })
  )
  // Mounting the saved terminals would start their shells.
  expect(mocks.acquireLease).toHaveBeenCalledExactlyOnceWith(WT, 'mine', [])
  // Without a wait between them, as two requests that arrive together.
  expect(ask({ browserPageId: 'mine' })).toEqual({ ...opened, found: 'reused' })
  expect(ask({ browserPageId: 'other-operation' })).toEqual({ ...opened, found: 'reused' })
  expect(tabs.state.createBrowserTab).toHaveBeenCalledOnce()
})

it('takes a page that shows the address in another profile', () => {
  tabs.add('work-page', { sessionProfileId: 'work' })
  expect(ask({ browserPageId: 'mine' })).toMatchObject({
    found: 'reused',
    browserPageId: 'work-page'
  })
  expect(tabs.state.createBrowserTab).not.toHaveBeenCalled()
})

it.each([
  ['shows another address now', { url: URL_B }],
  ['is in another workspace now', { worktreeId: OTHER }]
])('leaves its own page alone when that %s', (_name, page) => {
  tabs.add('mine', page)
  expect(ask({ browserPageId: 'mine' })).toMatchObject({
    found: 'elsewhere',
    browserPageId: 'mine'
  })
  expect(tabs.state.createBrowserTab).not.toHaveBeenCalled()
})

it('only looks when it may not open', () => {
  const lookup = { reuse: { create: false } }
  expect(ask(lookup)).toEqual({ requestId: 'request', found: 'none' })
  tabs.add('page')
  expect(ask(lookup)).toMatchObject({ found: 'reused' })
  expect(tabs.state.createBrowserTab).not.toHaveBeenCalled()
  // A lease would keep the page awake for an automation that never comes.
  expect(mocks.acquireLease).not.toHaveBeenCalled()
})

it.each<[string, Partial<Page>]>([
  ['a document preview', { docLocation: { filePath: '/repo/a.html' } }],
  ['a page that a paired server shows', { browserRuntimeEnvironmentId: 'server-1' }],
  ['a page in another workspace', { worktreeId: OTHER }],
  ['a page at another address', { url: URL_B }]
])("doesn't take %s for the page", (_name, page) => {
  tabs.add('page', page)
  expect(ask()).toMatchObject({ found: 'opened' })
})

it("doesn't take a page whose server handle came later for its own", () => {
  tabs.add('page')
  tabs.state.remoteBrowserPageHandlesByPageId.page = { environmentId: 'server-1' }
  expect(ask({ reuse: { create: false } })).toMatchObject({ found: 'none' })
})

it('still opens a second tab for a request that asks for one', () => {
  tabs.add('page')
  expect(ask({ reuse: undefined })).toEqual({
    requestId: 'request',
    browserPageId: 'minted-page'
  })
  expect(tabs.state.createBrowserTab).toHaveBeenCalledOnce()
  expect(mocks.acquireLease).toHaveBeenCalledExactlyOnceWith(WT, 'minted-page', undefined)
})
