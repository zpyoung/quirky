import { describe, it, expect, vi, beforeEach } from 'vitest'
import './store-toast-and-agent-title-mocks-fixture'
import type { BrowserPage, BrowserWorkspace } from '../../../../shared/browser-workspace-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session-state-types'
import {
  RemoteBrowserPageSession,
  type RemoteBrowserPageSessionDeps
} from '@/components/browser-pane/stream-remote/remote-browser-page-session'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { resetRestoredBrowserClientHostAttachForTests } from '@/runtime/restored-client-hosted-browser-host-attach'
import { createTestStore } from './store-test-helpers'
import { createStoreSessionMockApi, makeBrowserTab } from './store-session-test-harness'
import { bootStore, savedSession } from './store-session-hydration-fixture'
import { WT1, terminalRows } from './store-workspace-scenario-fixture'

const mockApi = createStoreSessionMockApi()
const FLOATING = FLOATING_TERMINAL_WORKTREE_ID

const bootActive = (state: Parameters<typeof bootStore>[1] = {}) =>
  bootStore([WT1], { activeWorktreeId: WT1, ...state })

const browser = (id: string, url = 'https://example.com', worktreeId = WT1) =>
  makeBrowserTab({ id, worktreeId, url })

const storedPage = (overrides: Partial<BrowserPage> & { id: string; workspaceId: string }) => ({
  worktreeId: WT1,
  url: 'https://example.com',
  title: 'Example',
  loading: false,
  faviconUrl: null,
  canGoBack: false,
  canGoForward: false,
  loadError: null,
  createdAt: 1,
  ...overrides
})

function hydrate(
  store: ReturnType<typeof createTestStore>,
  tabsByWorktree: Record<string, BrowserWorkspace[]>,
  session: Partial<WorkspaceSessionState> = {}
) {
  store.getState().hydrateBrowserSession(
    savedSession({
      activeWorktreeId: WT1,
      browserTabsByWorktree: tabsByWorktree,
      ...session
    })
  )
  return store.getState()
}

const restoreAsBrowser = {
  activeBrowserTabIdByWorktree: { [WT1]: 'browser-1' },
  activeTabTypeByWorktree: { [WT1]: 'browser' as const }
}

describe('hydrateBrowserSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('falls back to the first valid browser tab when the persisted active browser tab is missing', () => {
    const s = hydrate(
      bootActive(),
      { [WT1]: [browser('browser-1'), browser('browser-2', 'https://openai.com')] },
      {
        activeBrowserTabIdByWorktree: { [WT1]: 'missing-browser-id' },
        activeTabTypeByWorktree: { [WT1]: 'browser' }
      }
    )

    expect(s.browserTabsByWorktree[WT1]).toHaveLength(2)
    expect(s.activeBrowserTabIdByWorktree[WT1]).toBe('browser-1')
    expect(s.activeBrowserTabId).toBe('browser-1')
  })

  it('synthesizes a page for a browser workspace whose persisted page list is empty', () => {
    // Why: session salvage drops a corrupt page by rebuilding the array, so the
    // key survives holding []. Treating that as "has pages" restores a workspace
    // with no page at all — a dead about:blank tab nothing prunes or reloads.
    const s = hydrate(
      bootActive(),
      { [WT1]: [browser('browser-1')] },
      { browserPagesByWorkspace: { 'browser-1': [] } }
    )

    expect(s.browserPagesByWorkspace['browser-1']).toHaveLength(1)
    expect(s.browserPagesByWorkspace['browser-1'][0].url).toBe('https://example.com')
    expect(s.browserTabsByWorktree[WT1][0].activePageId).toBe(
      s.browserPagesByWorkspace['browser-1'][0].id
    )
  })

  it('drops legacy window close bypass state during hydration', () => {
    const legacyPage: BrowserPage & { allowWindowClose: boolean } = {
      ...storedPage({ id: 'page-1', workspaceId: 'browser-1' }),
      allowWindowClose: true
    }

    const s = hydrate(
      bootActive(),
      { [WT1]: [browser('browser-1', legacyPage.url)] },
      {
        browserPagesByWorkspace: { 'browser-1': [legacyPage] },
        activeBrowserTabIdByWorktree: { [WT1]: 'browser-1' }
      }
    )

    expect(s.browserPagesByWorkspace['browser-1']?.[0]).not.toHaveProperty('allowWindowClose')
  })

  it('restores floating workspace browser tabs without a repo worktree', () => {
    const store = createTestStore()
    store.setState({ activeWorktreeId: FLOATING })

    const s = hydrate(
      store,
      { [FLOATING]: [browser('floating-browser-1', 'https://example.com', FLOATING)] },
      {
        activeRepoId: null,
        activeWorktreeId: FLOATING,
        activeBrowserTabIdByWorktree: { [FLOATING]: 'floating-browser-1' },
        activeTabTypeByWorktree: { [FLOATING]: 'browser' }
      }
    )

    expect(s.browserTabsByWorktree[FLOATING]).toHaveLength(1)
    expect(s.activeBrowserTabIdByWorktree[FLOATING]).toBe('floating-browser-1')
  })

  it('restores activeTabTypeByWorktree for browser worktrees when hydrateEditorSession was a no-op', () => {
    // hydrateEditorSession returns {} with no editor files, so the map stays empty.
    const s = hydrate(
      bootActive({ activeTabTypeByWorktree: {} }),
      { [WT1]: [browser('browser-1')] },
      restoreAsBrowser
    )

    // hydrateBrowserSession must merge 'browser' into activeTabTypeByWorktree, else setActiveWorktree defaults to 'terminal' → blank screen.
    expect(s.activeTabTypeByWorktree[WT1]).toBe('browser')
    expect(s.activeTabType).toBe('browser')
    expect(s.activeBrowserTabId).toBe('browser-1')
  })

  it('does not overwrite existing activeTabTypeByWorktree entries from hydrateEditorSession', () => {
    const s = hydrate(
      bootActive({ activeTabTypeByWorktree: { [WT1]: 'editor' } }),
      { [WT1]: [browser('browser-1')] },
      restoreAsBrowser
    )

    expect(s.activeTabTypeByWorktree[WT1]).toBe('editor')
  })

  it('drops browser tabs for invalid worktrees', () => {
    const gone = 'repo1::/path/gone'

    const s = hydrate(
      bootActive(),
      {
        [WT1]: [browser('browser-1')],
        [gone]: [browser('browser-bad', 'https://bad.invalid', gone)]
      },
      { activeBrowserTabIdByWorktree: { [WT1]: 'browser-1', [gone]: 'browser-bad' } }
    )

    expect(s.browserTabsByWorktree[WT1]).toHaveLength(1)
    expect(s.browserTabsByWorktree[gone]).toBeUndefined()
    expect(s.activeBrowserTabIdByWorktree[gone]).toBeUndefined()
  })

  it('normalizes stale browser tab-type restores when the worktree has no browser tabs', () => {
    const tabsByWorktree = { [WT1]: terminalRows(WT1, 'terminal-1') }
    const store = bootActive({
      tabsByWorktree,
      activeTabTypeByWorktree: { [WT1]: 'browser' },
      activeTabType: 'browser'
    })

    const s = hydrate(
      store,
      {},
      {
        activeTabId: 'terminal-1',
        tabsByWorktree,
        activeBrowserTabIdByWorktree: {},
        activeTabTypeByWorktree: { [WT1]: 'browser' }
      }
    )

    expect(s.activeTabTypeByWorktree[WT1]).toBe('terminal')
    expect(s.activeTabType).toBe('terminal')
    expect(s.activeBrowserTabIdByWorktree[WT1]).toBeUndefined()
    expect(s.activeBrowserTabId).toBeNull()
  })
})

describe('hydrateBrowserSession remote page handle seeding', () => {
  function createHydratedStore(page: Partial<BrowserPage> = {}) {
    const store = bootActive()
    const url = 'https://example.com/'
    hydrate(
      store,
      { [WT1]: [browser('workspace-1', url)] },
      {
        browserPagesByWorkspace: {
          'workspace-1': [
            storedPage({
              workspaceId: 'workspace-1',
              url,
              browserRuntimeEnvironmentId: 'env-1',
              ...page,
              id: 'page-1'
            })
          ]
        },
        activeBrowserTabIdByWorktree: { [WT1]: 'workspace-1' }
      }
    )
    return store
  }

  const clientHosted = {
    remoteBrowserPageId: 'remote-page-1',
    remoteBrowserPageClientHosted: true
  }
  const serverHosted = { remoteBrowserPageId: 'remote-page-1' }
  const handles = (store: ReturnType<typeof createHydratedStore>) =>
    store.getState().remoteBrowserPageHandlesByPageId

  beforeEach(() => {
    vi.clearAllMocks()
    resetRestoredBrowserClientHostAttachForTests()
  })

  // Why the wiring and not just the helper: the runtime only hands retained pages back when this
  // desktop attaches as a host, and nothing else in the boot chain starts one after a relaunch.
  it('starts the browser client host for a restored client-hosted page', () => {
    createHydratedStore(clientHosted)

    expect(mockApi.runtimeEnvironments.prepareBrowserClientHostPlacement).toHaveBeenCalledWith({
      selector: 'env-1',
      preference: 'auto'
    })
  })

  it('starts no browser client host for a restored server-hosted page', () => {
    createHydratedStore(serverHosted)

    expect(mockApi.runtimeEnvironments.prepareBrowserClientHostPlacement).not.toHaveBeenCalled()
  })

  // Why: without a seeded handle the restored pane sees no remote page at all and falls through to
  // a bare browser.tabCreate — a silent downgrade to a blank server page.
  it('seeds a remote page handle for a restored client-hosted page', () => {
    expect(handles(createHydratedStore(clientHosted))['page-1']).toEqual({
      environmentId: 'env-1',
      remotePageId: 'remote-page-1',
      restoredFromSession: true,
      restoredClientHosted: true
    })
  })

  // Why no placement: the persisted generations are from the host lease that just died, and
  // attaching against them strands the pane on the unavailable notice.
  it('seeds no placement for a restored client-hosted page', () => {
    expect(handles(createHydratedStore(clientHosted))['page-1']?.placement).toBeUndefined()
  })

  // Why nothing is seeded for a server-hosted page: it lives on the runtime, and a runtime that
  // restarted while this desktop was closed no longer has it. A seeded handle sends the pane down
  // the adopt branch, which answers browser_tab_not_found by deleting the row.
  it.each([
    ['handle for a restored server-hosted page', serverHosted],
    ['handle for a page persisted without a remote page id', {}],
    [
      'handle for a client-local page that carries no runtime environment',
      { browserRuntimeEnvironmentId: undefined, ...serverHosted }
    ]
  ])('seeds no %s', (_title, page) => {
    expect(handles(createHydratedStore(page))).toEqual({})
  })

  // Why this drives the real session object: what a seeded handle does to a pane is decided inside
  // ensureRemotePage. Asserting the store map alone says nothing about which branch it picks.
  function createStreamedSession(
    store: ReturnType<typeof createTestStore>,
    deps: {
      callRpc: RemoteBrowserPageSessionDeps['callRpc']
      currentUrl: string
      closeMissingRemotePage?: (remotePageId: string | null) => void
    }
  ): RemoteBrowserPageSession {
    let remotePage: string | null = null
    return new RemoteBrowserPageSession({
      tokens: {
        isCurrent: () => true,
        get remotePage() {
          return remotePage
        },
        setRemotePage: (value: string | null) => {
          remotePage = value
        }
      } as never,
      callRpc: deps.callRpc,
      getWorktreeSelector: () => WT1,
      getCurrentUrl: () => deps.currentUrl,
      readStoredHandle: () => store.getState().remoteBrowserPageHandlesByPageId['page-1'] ?? null,
      writeStoredHandle: (handle) => store.getState().setRemoteBrowserPageHandle('page-1', handle),
      removeStoredHandle: (remotePageId) =>
        store.getState().removeRemoteBrowserPageHandle('page-1', remotePageId),
      applyTabInfo: () => {},
      closeMissingRemotePage: deps.closeMissingRemotePage ?? (() => {})
    })
  }

  const ensurePage = (session: RemoteBrowserPageSession) =>
    session.ensureRemotePage({
      environmentId: 'env-1',
      generation: 1,
      remotePageId: null
    } as never)

  it('adopts a remote page this session already created', async () => {
    const store = createHydratedStore()
    store.getState().setRemoteBrowserPageHandle('page-1', {
      environmentId: 'env-1',
      remotePageId: 'remote-page-1'
    })
    const callRpc = vi.fn(async (_target: unknown, _method: string) => ({
      tab: { url: 'https://example.com/', title: 'Example' }
    }))
    const session = createStreamedSession(store, {
      callRpc: callRpc as never,
      currentUrl: 'https://example.com/'
    })

    expect(await ensurePage(session)).toBe('remote-page-1')
    expect(callRpc.mock.calls.map(([, method]) => method)).toEqual(['browser.tabShow'])
  })

  // Why the runtime is made to answer browser_tab_not_found: that is what a runtime restarted while
  // the desktop was closed says, and the adopt branch answers it by closing the row. Re-creating is
  // what the user sees as their tab coming back at the URL they left it on.
  it('re-creates a restored server-hosted page at its saved URL instead of adopting it', async () => {
    const saved = 'https://example.com/saved'
    const store = createHydratedStore({ ...serverHosted, url: saved })
    const callRpc = vi.fn(async (_target: unknown, method: string, _params?: unknown) => {
      if (method === 'browser.tabShow') {
        throw new RuntimeRpcCallError({
          ok: false,
          error: { code: 'browser_tab_not_found', message: 'browser_tab_not_found' }
        } as never)
      }
      return { browserPageId: 'remote-page-2' }
    })
    const closeMissingRemotePage = vi.fn()
    const session = createStreamedSession(store, {
      callRpc: callRpc as never,
      currentUrl: saved,
      closeMissingRemotePage
    })

    const resolved = await ensurePage(session)

    expect(closeMissingRemotePage).not.toHaveBeenCalled()
    expect(callRpc.mock.calls.map(([, method]) => method)).toEqual(['browser.tabCreate'])
    expect(callRpc.mock.calls[0]?.[2]).toMatchObject({ url: saved })
    expect(resolved).toBe('remote-page-2')
  })
})
