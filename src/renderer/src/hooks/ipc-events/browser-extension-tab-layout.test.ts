import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  BrowserExtensionTabMutation,
  BrowserExtensionTabMutationReply
} from '../../../../shared/browser-extension-tab-layout'

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  views: new Map<string, { getWebContentsId: () => number }>(),
  registered: new Map<string, number>()
}))
vi.mock('@/store', () => ({
  useAppStore: { getState: () => mocks.state, subscribe: () => () => {} }
}))
vi.mock('@/components/browser-pane/host-guest/webview-registry', () => ({
  webviewRegistry: mocks.views,
  registeredWebContentsIds: mocks.registered
}))
vi.mock('@/components/browser-pane/host-guest/browser-guest-eviction-veto', () => ({
  browserPageVetoesGuestEviction: () => false
}))

import { registerBrowserExtensionTabLayout } from './browser-extension-tab-layout'

const SOURCE = 'page-source'
const ADJACENT = 'page-adjacent'
const OTHER_SPLIT = 'page-other-split'

function fixture() {
  const subscriptions: (() => void)[] = []
  const group = { id: 'strip', tabOrder: ['source', 'terminal', 'adjacent'] }
  const other = { id: 'second-strip', tabOrder: ['other-split'] }
  mocks.state = {
    workspaceSessionReady: true,
    groupsByWorktree: { wt: [group, other] },
    unifiedTabsByWorktree: {
      wt: [
        { id: 'other-split', contentType: 'browser', entityId: 'browser-other', groupId: other.id },
        { id: 'adjacent', contentType: 'browser', entityId: 'browser-adjacent', groupId: group.id },
        { id: 'source', contentType: 'browser', entityId: 'browser-source', groupId: group.id },
        { id: 'terminal', contentType: 'terminal', entityId: 'terminal', groupId: group.id }
      ]
    },
    browserPagesByWorkspace: {
      'browser-source': [{ id: SOURCE }],
      'browser-adjacent': [{ id: ADJACENT }],
      'browser-other': [{ id: OTHER_SPLIT }]
    },
    remoteBrowserPageHandlesByPageId: {},
    reorderUnifiedTabs: (_groupId: string, order: string[]) => {
      group.tabOrder = order
    }
  }
  mocks.registered.set(SOURCE, 41)
  mocks.views.set(SOURCE, { getWebContentsId: () => 41 })
  let apply: ((request: BrowserExtensionTabMutation) => void) | undefined
  const reply = Promise.withResolvers<BrowserExtensionTabMutationReply>()
  vi.stubGlobal('window', {
    api: {
      browser: {
        reportExtensionTabLayout: () => {},
        onExtensionTabMutation: (listener: typeof apply) => {
          apply = listener
          return () => {}
        },
        admitExtensionTabMutation: async () => true,
        replyExtensionTabMutation: reply.resolve
      }
    }
  })
  registerBrowserExtensionTabLayout(subscriptions)
  const move = (beforePageId: string | null, expectedPages: string[]) => {
    apply?.({
      kind: 'move',
      requestId: 'move',
      expiresAt: Number.MAX_SAFE_INTEGER,
      sources: [{ pageId: SOURCE, guestId: 41 }],
      beforePageId,
      expectedPages
    })
    return reply.promise
  }
  return { group, other, move, close: () => subscriptions.forEach((dispose) => dispose()) }
}

afterEach(() => {
  vi.unstubAllGlobals()
  mocks.registered.clear()
  mocks.views.clear()
})

describe('extension tab moves in the renderer', () => {
  it('reorders the browser card without reordering the other cards', async () => {
    const browser = fixture()
    try {
      await expect(browser.move(null, [SOURCE, ADJACENT])).resolves.toEqual({
        requestId: 'move',
        applied: true
      })
      expect(browser.group.tabOrder).toEqual(['terminal', 'adjacent', 'source'])
      expect(browser.other.tabOrder).toEqual(['other-split'])
    } finally {
      browser.close()
    }
  })

  it.each([
    { anchor: ADJACENT, expected: [ADJACENT, SOURCE] },
    { anchor: OTHER_SPLIT, expected: [SOURCE, ADJACENT] }
  ])('refuses a stale or unrelated strip destination ($anchor)', async ({ anchor, expected }) => {
    const browser = fixture()
    try {
      await expect(browser.move(anchor, expected)).resolves.toEqual({
        requestId: 'move',
        applied: false
      })
      expect(browser.group.tabOrder).toEqual(['source', 'terminal', 'adjacent'])
    } finally {
      browser.close()
    }
  })
})
