import type {
  BrowserExtensionTabLayout,
  BrowserExtensionTabMutation,
  BrowserExtensionTabMutationTarget
} from '../../../../shared/browser-extension-tab-layout'
import { getBrowserGuestVisibility } from '@/components/browser-pane/host-guest/browser-guest-activity'
import { browserPageVetoesGuestEviction } from '@/components/browser-pane/host-guest/browser-guest-eviction-veto'
import {
  destroyPersistentWebview,
  registeredWebContentsIds,
  webviewRegistry
} from '@/components/browser-pane/host-guest/webview-registry'
import { useAppStore } from '@/store'
import { isUnifiedTabPinned } from '@/store/pinned-tab-close-guard'
import type { AppState } from '@/store/types'

export function readBrowserExtensionTabLayout(
  state: Pick<
    AppState,
    | 'groupsByWorktree'
    | 'unifiedTabsByWorktree'
    | 'browserPagesByWorkspace'
    | 'remoteBrowserPageHandlesByPageId'
  >
): BrowserExtensionTabLayout {
  const rows: BrowserExtensionTabLayout = []
  for (const [worktreeId, groups] of Object.entries(state.groupsByWorktree)) {
    const unifiedTabs = state.unifiedTabsByWorktree[worktreeId]
    if (!unifiedTabs?.length) {
      continue
    }
    const browserByTab = new Map(
      unifiedTabs.flatMap((tab) =>
        tab.contentType === 'browser' ? [[tab.id, tab.entityId] as const] : []
      )
    )
    for (const group of groups) {
      for (const tabId of group.tabOrder) {
        const workspaceId = browserByTab.get(tabId)
        if (!workspaceId) {
          continue
        }
        const pages = state.browserPagesByWorkspace[workspaceId] ?? []
        for (const page of pages) {
          if (!page.docLocation && !state.remoteBrowserPageHandlesByPageId[page.id]) {
            rows.push({
              pageId: page.id,
              worktreeId,
              groupId: group.id,
              workspaceId,
              movable: pages.length === 1
            })
          }
        }
      }
    }
  }
  return rows
}

function guestMatches({ pageId, guestId }: BrowserExtensionTabMutationTarget): boolean {
  const webview = webviewRegistry.get(pageId)
  return (
    !!webview &&
    registeredWebContentsIds.get(pageId) === guestId &&
    webview.getWebContentsId() === guestId
  )
}

function reorder(
  state: AppState,
  sources: BrowserExtensionTabMutationTarget[],
  beforePageId: string | null,
  expected: string[]
): { groupId: string; worktreeId: string; order: string[] } | null {
  if (!sources.every(guestMatches)) {
    return null
  }
  const layout = readBrowserExtensionTabLayout(state)
  const first = layout.find(({ pageId }) => pageId === sources[0]?.pageId)
  if (!first) {
    return null
  }
  const group = state.groupsByWorktree[first.worktreeId]?.find(({ id }) => id === first.groupId)
  if (!group) {
    return null
  }
  const current = layout.filter(
    (row) => row.groupId === group.id && row.worktreeId === first.worktreeId
  )
  if (
    current.length !== expected.length ||
    current.some(({ pageId }, index) => pageId !== expected[index])
  ) {
    return null
  }
  const browserTab = (pageId: string): string | undefined => {
    const row = layout.find((entry) => entry.pageId === pageId)
    if (
      !row?.movable ||
      row.groupId !== group.id ||
      row.worktreeId !== first.worktreeId ||
      isUnifiedTabPinned(state, row.worktreeId, row.workspaceId)
    ) {
      return undefined
    }
    return state.unifiedTabsByWorktree[row.worktreeId]?.find(
      (tab) =>
        tab.groupId === group.id &&
        tab.contentType === 'browser' &&
        tab.entityId === row.workspaceId
    )?.id
  }
  const moving = new Set<string>()
  for (const { pageId } of sources) {
    const tab = browserTab(pageId)
    if (!tab || moving.has(tab)) {
      return null
    }
    moving.add(tab)
  }
  const order = group.tabOrder.filter((tabId) => !moving.has(tabId))
  const before = beforePageId ? browserTab(beforePageId) : undefined
  const index = before ? order.indexOf(before) : order.length
  if ((beforePageId !== null && !before) || index < 0) {
    return null
  }
  order.splice(index, 0, ...moving)
  return { groupId: group.id, worktreeId: first.worktreeId, order }
}

async function tryApply(
  request: BrowserExtensionTabMutation,
  admit: (requestId: string) => Promise<boolean>
): Promise<boolean> {
  if (
    Date.now() >= request.expiresAt ||
    !(await admit(request.requestId)) ||
    Date.now() >= request.expiresAt
  ) {
    return false
  }
  const store = useAppStore.getState()
  if (request.kind === 'discard') {
    const { pageId } = request.target
    const visibility = getBrowserGuestVisibility(pageId)
    if (
      !guestMatches(request.target) ||
      visibility?.visible !== false ||
      !readBrowserExtensionTabLayout(store).some((row) => row.pageId === pageId) ||
      browserPageVetoesGuestEviction(pageId) ||
      store.browserAudiblePageIds[pageId]
    ) {
      return false
    }
    await destroyPersistentWebview(pageId)
    return !webviewRegistry.has(pageId)
  }
  const move = reorder(store, request.sources, request.beforePageId, request.expectedPages)
  if (!move) {
    return false
  }
  store.reorderUnifiedTabs(move.groupId, move.order)
  const updated = useAppStore
    .getState()
    .groupsByWorktree[move.worktreeId]?.find(({ id }) => id === move.groupId)?.tabOrder
  return (
    !!updated &&
    updated.length === move.order.length &&
    updated.every((id, index) => id === move.order[index])
  )
}

export function registerBrowserExtensionTabLayout(unsubs: (() => void)[]): void {
  const {
    reportExtensionTabLayout,
    onExtensionTabMutation,
    admitExtensionTabMutation,
    replyExtensionTabMutation
  } = window.api.browser ?? {}
  if (
    !reportExtensionTabLayout ||
    !onExtensionTabMutation ||
    !admitExtensionTabMutation ||
    !replyExtensionTabMutation
  ) {
    return
  }
  let disposed = false
  let scheduled = false
  let previous: BrowserExtensionTabLayout = []
  const report = (): void => {
    const rows = readBrowserExtensionTabLayout(useAppStore.getState())
    if (
      rows.length === previous.length &&
      rows.every((row, index) => {
        const prior = previous[index]
        return (
          prior?.pageId === row.pageId &&
          prior.groupId === row.groupId &&
          prior.workspaceId === row.workspaceId &&
          prior.worktreeId === row.worktreeId &&
          prior.movable === row.movable
        )
      })
    ) {
      return
    }
    previous = rows
    reportExtensionTabLayout(rows)
  }
  const publish = (): void => {
    if (scheduled || disposed) {
      return
    }
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (!disposed && useAppStore.getState().workspaceSessionReady) {
        report()
      }
    })
  }
  unsubs.push(
    useAppStore.subscribe((next, prev) => {
      if (
        next.workspaceSessionReady !== prev.workspaceSessionReady ||
        next.groupsByWorktree !== prev.groupsByWorktree ||
        next.unifiedTabsByWorktree !== prev.unifiedTabsByWorktree ||
        next.browserPagesByWorkspace !== prev.browserPagesByWorkspace ||
        next.remoteBrowserPageHandlesByPageId !== prev.remoteBrowserPageHandlesByPageId
      ) {
        publish()
      }
    })
  )
  unsubs.push(
    onExtensionTabMutation((request) => {
      void tryApply(request, admitExtensionTabMutation).then(
        (applied) => {
          if (applied) {
            report()
          }
          replyExtensionTabMutation({ requestId: request.requestId, applied })
        },
        () => replyExtensionTabMutation({ requestId: request.requestId, applied: false })
      )
    })
  )
  unsubs.push(() => {
    disposed = true
  })
  publish()
}
