import type * as BrowserFocusModule from '@/components/browser-pane/host-guest/browser-focus'
import { beforeEach, expect, it, vi } from 'vitest'
import { createStoreCascadesMockApi } from '@/store/slices/store-cascades-test-harness'
import { openFileInBrowserTab } from './file-preview'
import { openWorkspaceBrowserTabForLink } from './workspace-browser-tab-open'
import { captureLinkOpenIntent } from './link-open-intent'
import type { BrowserOpenOutcome } from './browser-link-destination'
import {
  createBrowserLinkTestStore,
  WORKSPACE,
  URL_TO_OPEN,
  type BrowserLinkTestStore
} from './browser-link-open.test-fixture'

const mocks = vi.hoisted(() => ({ getState: vi.fn() }))
vi.mock('@/store', () => ({ useAppStore: { getState: () => mocks.getState() } }))
vi.mock('@/components/browser-pane/host-guest/browser-focus', async (importOriginal) => ({
  ...(await importOriginal<typeof BrowserFocusModule>()),
  requestBrowserFocus: vi.fn()
}))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn(), warning: vi.fn() }
}))

let store: BrowserLinkTestStore
beforeEach(() => {
  createStoreCascadesMockApi()
  Object.defineProperty(window.api, 'browser', {
    value: {
      notifyActiveTabChanged: vi.fn().mockResolvedValue(undefined)
    },
    configurable: true
  })
  store = createBrowserLinkTestStore()
  mocks.getState.mockImplementation(() => store.getState())
  store.setState({
    defaultBrowserSessionProfileIdByHostId: { local: 'default' },
    browserSessionProfilesByHostId: {
      local: [
        {
          id: 'default',
          scope: 'default',
          partition: 'persist:shared',
          label: 'Default',
          source: null
        }
      ]
    }
  })
})

function open(surface: 'http' | 'html'): Promise<BrowserOpenOutcome> {
  const linkContext = {
    linkIntent: captureLinkOpenIntent(store.getState(), WORKSPACE, 'source')
  }
  if (surface === 'http') {
    return openWorkspaceBrowserTabForLink({
      workspaceId: WORKSPACE,
      url: URL_TO_OPEN,
      intent: { kind: 'url' },
      linkContext
    })
  }
  return new Promise((resolve) =>
    openFileInBrowserTab({
      filePath: '/repo/report.html',
      worktreeId: WORKSPACE,
      linkContext,
      onLinkOutcome: resolve
    })
  )
}

it.each([undefined, null])(
  'keeps the shared local default independent of the selected remote profile (%s)',
  async (localDefault) => {
    store.setState({
      browserSessionHostIdOverride: 'runtime:remote',
      defaultBrowserSessionProfileId: 'remote-only',
      defaultBrowserSessionProfileIdByHostId: { local: localDefault }
    })
    const opened = await open('http')
    if (opened.status !== 'opened') {
      throw new Error('Expected local browser page')
    }
    expect(
      store
        .getState()
        .browserTabsByWorktree[WORKSPACE]?.find(
          (workspace) => workspace.id === opened.result.browserWorkspaceId
        )
    ).toMatchObject({ sessionProfileId: null, sessionPartition: 'persist:shared' })
  }
)
