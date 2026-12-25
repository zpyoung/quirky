import {
  destroyPersistentWebview,
  registeredWebContentsIds,
  webviewRegistry
} from '@/components/browser-pane/host-guest/webview-registry'
import { hasUnsentBrowserNotes } from '@/store/slices/browser/browser-page-annotation'
import { isUnifiedTabPinned } from '../../store/pinned-tab-close-guard'
import { translate } from '@/i18n/i18n'
import { closeBrowserTabWithReply } from './browser-tab-close-with-reply'
import { useAppStore } from '../../store'
import { acquireBrowserAutomationBootstrapLease } from './browser-automation-bootstrap-lease'
import {
  browserTabSplitTarget,
  existingBrowserPaneGroupId,
  splitCallerWorktreeId
} from './browser-tab-split-placement'
import { findRequestedBrowserPage } from './browser-request-page-reuse'
import {
  findBrowserTabWorktreeId,
  isBrowserWorkspaceOwnedByPairedServer,
  isDesktopRenderedBrowserTab,
  resolveRemoteCliBrowserWorkspace
} from './browser-request-workspace-owner'

function pairedServerWorkspaceError(): string {
  return translate(
    'browser.request.pairedServerWorkspace',
    "This workspace runs on a paired server. Use that server's browser tabs."
  )
}

// Why after restore: main holds hidden-tab wake requests until a restored workspace can take them.
// Register after registerBrowserRequestIpcBridge, whose listener takes those requests.
export function signalBrowserTabRequestsReadyAfterRestore(unsubs: (() => void)[]): void {
  if (useAppStore.getState().workspaceSessionReady) {
    window.api.ui.browserTabRequestsReady?.()
    return
  }
  const unsubscribe = useAppStore.subscribe((state) => {
    if (state.workspaceSessionReady) {
      unsubscribe()
      window.api.ui.browserTabRequestsReady?.()
    }
  })
  unsubs.push(unsubscribe)
}

// Why owner, not the Active Server setting: these requests come from this desktop's own runtime,
// which only names workspaces it runs, so focus on a paired server must not refuse them (#22275).
export function registerBrowserRequestIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onRequestRemoteCliBrowserScope((data) => {
      let workspaceId: string | null = null
      try {
        workspaceId = resolveRemoteCliBrowserWorkspace(useAppStore.getState(), data)
      } catch {
        // Why: an owner this window cannot prove is a refusal, never a pass.
        workspaceId = null
      }
      window.api.ui.replyRemoteCliBrowserScope({ requestId: data.requestId, workspaceId })
    })
  )
  unsubs.push(
    window.api.ui.onRequestTabCreate((data) => {
      try {
        const store = useAppStore.getState()
        const worktreeId =
          data.worktreeId ??
          (data.split ? splitCallerWorktreeId(store, data.splitFromTabId) : undefined) ??
          store.activeWorktreeId
        if (!worktreeId) {
          window.api.ui.replyTabCreate({
            requestId: data.requestId,
            error: translate('auto.hooks.useIpcEvents.f000b2ff76', 'No active worktree')
          })
          return
        }
        // Why only the fallback: main resolved an explicit id against its own catalog already.
        if (!data.worktreeId && isBrowserWorkspaceOwnedByPairedServer(store, worktreeId)) {
          window.api.ui.replyTabCreate({
            requestId: data.requestId,
            error: pairedServerWorkspaceError()
          })
          return
        }
        if (data.reuse) {
          const existing = findRequestedBrowserPage(store, worktreeId, data)
          if (existing.found !== 'none' || !data.reuse.create) {
            window.api.ui.replyTabCreate({ requestId: data.requestId, ...existing })
            return
          }
        }
        // Why: CLI-created tabs should land in the active browser tab's group, not the terminal's UI-active group.
        const activeBrowserTabId = store.activeBrowserTabIdByWorktree[worktreeId]
        const activeBrowserUnifiedTab = activeBrowserTabId
          ? (store.unifiedTabsByWorktree[worktreeId] ?? []).find(
              (t) => t.contentType === 'browser' && t.entityId === activeBrowserTabId
            )
          : undefined

        const browserPaneGroupId = data.split
          ? existingBrowserPaneGroupId(
              store,
              worktreeId,
              data.splitFromTabId,
              activeBrowserUnifiedTab?.groupId
            )
          : undefined

        // Why: a user-initiated open (data.activate, e.g. mobile tapping an HTML path) foregrounds the tab so it lands in active-group order and publishes to mobile.
        // Agent/automation opens stay in the background (activate:false) in the active browser group.
        // A paired device's create is deliberately in that second class now: it must not move this host's
        // view, so it groups with the other browser tabs rather than landing in the UI-active group.
        const workspace = store.createBrowserTab(worktreeId, data.url, {
          title: data.url,
          browserPageId: data.browserPageId,
          ...(data.split && !browserPaneGroupId
            ? { split: browserTabSplitTarget(store, worktreeId, data.split, data.splitFromTabId) }
            : {
                targetGroupId:
                  browserPaneGroupId ??
                  (data.activate ? undefined : activeBrowserUnifiedTab?.groupId)
              }),
          // A split open asked to see the page beside the caller: show it there, keeping focus.
          ...(browserPaneGroupId ? { showInGroup: true } : {}),
          sessionProfileId: data.sessionProfileId,
          sessionPartition: data.sessionPartition,
          // Why null, not inferred: this desktop's runtime only ever asks for a page this desktop
          // renders, including one in a managed SSH host's workspace (as the tab bar's + does).
          browserRuntimeEnvironmentId: null,
          activate: data.activate === true
        })
        // Why: registerGuest fires with the page ID, not the workspace ID; return it so waitForTabRegistration can correlate.
        const pages = useAppStore.getState().browserPagesByWorkspace[workspace.id] ?? []
        const browserPageId = pages[0]?.id ?? workspace.id
        // Why no terminals: whoever asks for a reused page may only open the page, not start a shell.
        acquireBrowserAutomationBootstrapLease(
          worktreeId,
          browserPageId,
          data.reuse ? [] : undefined
        )
        window.api.ui.replyTabCreate({
          requestId: data.requestId,
          browserPageId,
          ...(data.reuse ? { found: 'opened' } : {})
        })
      } catch (err) {
        window.api.ui.replyTabCreate({
          requestId: data.requestId,
          error: err instanceof Error ? err.message : 'Tab creation failed'
        })
      }
    })
  )

  unsubs.push(
    window.api.ui.onRequestTabSetProfile((data) => {
      try {
        const store = useAppStore.getState()
        const pageWorktreeId = findBrowserTabWorktreeId(store, data.browserPageId)
        if (pageWorktreeId && isBrowserWorkspaceOwnedByPairedServer(store, pageWorktreeId)) {
          window.api.ui.replyTabSetProfile({
            requestId: data.requestId,
            error: pairedServerWorkspaceError()
          })
          return
        }
        const owningWorkspace = Object.values(store.browserTabsByWorktree)
          .flat()
          .find((workspace) => {
            if (workspace.id === data.browserPageId) {
              return true
            }
            const pages = store.browserPagesByWorkspace[workspace.id] ?? []
            return pages.some((page) => page.id === data.browserPageId)
          })
        if (!owningWorkspace) {
          window.api.ui.replyTabSetProfile({
            requestId: data.requestId,
            error: translate(
              'auto.hooks.useIpcEvents.0e3cf53060',
              'Browser tab {{value0}} not found',
              { value0: data.browserPageId }
            )
          })
          return
        }
        // Why: a workspace may host several browser pages; profile switch must tear down all sibling webviews, not just the IPC's.
        const workspacePages = store.browserPagesByWorkspace[owningWorkspace.id] ?? []
        if (workspacePages.length > 0) {
          for (const page of workspacePages) {
            // Document previews use a fixed partition, so profile changes must preserve their guests.
            if (!page.docLocation) {
              destroyPersistentWebview(page.id)
            }
          }
        } else {
          destroyPersistentWebview(data.browserPageId)
        }
        store.switchBrowserTabProfile(owningWorkspace.id, data.profileId, data.sessionPartition)
        window.api.ui.replyTabSetProfile({ requestId: data.requestId })
      } catch (err) {
        window.api.ui.replyTabSetProfile({
          requestId: data.requestId,
          error: err instanceof Error ? err.message : 'Tab profile update failed'
        })
      }
    })
  )

  unsubs.push(
    window.api.ui.onRequestTabClose((data) => {
      try {
        const store = useAppStore.getState()
        const explicitTargetId = data.tabId ?? null
        const replyBrowserTabNotFound = (tabId: string): void => {
          window.api.ui.replyTabClose({
            requestId: data.requestId,
            code: 'browser_tab_not_found',
            error: translate(
              'auto.hooks.useIpcEvents.0e3cf53060',
              'Browser tab {{value0}} not found',
              { value0: tabId }
            )
          })
        }
        // An extension's grant names one native guest, not its replacement or its workspace tab.
        const expectedGuestId = data.expectedGuestId
        if (expectedGuestId !== undefined) {
          const view = explicitTargetId ? webviewRegistry.get(explicitTargetId) : undefined
          if (
            !explicitTargetId ||
            !view ||
            registeredWebContentsIds.get(explicitTargetId) !== expectedGuestId ||
            view.getWebContentsId() !== expectedGuestId
          ) {
            replyBrowserTabNotFound(explicitTargetId ?? '')
            return
          }
        }
        const closeWithReply = (worktreeId: string, workspaceId: string, pageId?: string): void => {
          if (expectedGuestId !== undefined) {
            if (!pageId && isUnifiedTabPinned(store, worktreeId, workspaceId)) {
              window.api.ui.replyTabClose({
                requestId: data.requestId,
                error: translate(
                  'auto.hooks.useIpcEvents.2f6637fe6c',
                  'Browser tab {{value0}} is pinned',
                  { value0: workspaceId }
                )
              })
              return
            }
            const unsentNotes = pageId
              ? (store.browserAnnotationsByPageId?.[pageId]?.length ?? 0) > 0
              : hasUnsentBrowserNotes(store, workspaceId)
            // A guest grant must not outlive a confirmation prompt.
            if (unsentNotes) {
              window.api.ui.replyTabClose({
                requestId: data.requestId,
                error: translate(
                  'auto.hooks.ipc.events.browser.request.ipc.bridge.aa497a49e2',
                  'Browser tab has unsent notes'
                )
              })
              return
            }
          }
          closeBrowserTabWithReply({ requestId: data.requestId, worktreeId, workspaceId, pageId })
        }
        const tabToClose =
          explicitTargetId ??
          (data.worktreeId
            ? (store.activeBrowserTabIdByWorktree?.[data.worktreeId] ?? null)
            : store.activeBrowserTabId)
        if (!tabToClose) {
          window.api.ui.replyTabClose({
            requestId: data.requestId,
            error: translate('auto.hooks.useIpcEvents.a8d2bf8e9e', 'No active browser tab to close')
          })
          return
        }
        const closeWorktreeId = findBrowserTabWorktreeId(store, tabToClose)
        if (
          closeWorktreeId &&
          isBrowserWorkspaceOwnedByPairedServer(store, closeWorktreeId) &&
          !isDesktopRenderedBrowserTab(store, tabToClose)
        ) {
          window.api.ui.replyTabClose({
            requestId: data.requestId,
            error: pairedServerWorkspaceError()
          })
          return
        }
        // Why: the bridge keys tabs by browserPageId, but closeBrowserTab expects a workspace id.
        // Per the CLI's `tab close --page` contract, close only that page unless it is the last in its workspace.
        const isWorkspaceId = Object.values(store.browserTabsByWorktree)
          .flat()
          .some((ws) => ws.id === tabToClose)
        if (!isWorkspaceId || expectedGuestId !== undefined) {
          const owningWorkspace = Object.entries(store.browserPagesByWorkspace).find(([, pages]) =>
            pages.some((p) => p.id === tabToClose)
          )
          if (owningWorkspace) {
            const [workspaceId, pages] = owningWorkspace
            const owningWorktreeId =
              Object.entries(store.browserTabsByWorktree).find(([, tabs]) =>
                tabs.some((tab) => tab.id === workspaceId)
              )?.[0] ?? null
            if (
              (data.worktreeId && owningWorktreeId !== data.worktreeId) ||
              (expectedGuestId !== undefined && !owningWorktreeId)
            ) {
              replyBrowserTabNotFound(tabToClose)
              return
            }
            if (owningWorktreeId) {
              closeWithReply(
                owningWorktreeId,
                workspaceId,
                pages.length > 1 ? tabToClose : undefined
              )
              return
            }
            if (pages.length <= 1) {
              store.closeBrowserTab(workspaceId)
            } else {
              store.closeBrowserPage(tabToClose)
            }
            window.api.ui.replyTabClose({ requestId: data.requestId })
            return
          }
          if (expectedGuestId !== undefined) {
            replyBrowserTabNotFound(tabToClose)
            return
          }
        }
        const owningWorktreeId =
          Object.entries(store.browserTabsByWorktree).find(([, tabs]) =>
            tabs.some((tab) => tab.id === tabToClose)
          )?.[0] ?? null
        if (owningWorktreeId) {
          if (data.worktreeId && owningWorktreeId !== data.worktreeId) {
            replyBrowserTabNotFound(tabToClose)
            return
          }
          closeWithReply(owningWorktreeId, tabToClose)
          return
        }
        if (explicitTargetId) {
          replyBrowserTabNotFound(explicitTargetId)
          return
        }
        store.closeBrowserTab(tabToClose)
        window.api.ui.replyTabClose({ requestId: data.requestId })
      } catch (err) {
        window.api.ui.replyTabClose({
          requestId: data.requestId,
          error: err instanceof Error ? err.message : 'Tab close failed'
        })
      }
    })
  )
}
