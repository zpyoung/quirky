import { hasUnsentBrowserNotes } from '@/store/slices/browser/browser-page-annotation'
import { isLocalSessionTabCloseOwned } from '@/runtime/local-session-tab-close-owner'
import {
  closeMobileSessionTabInStore,
  resolveSessionTabEditorClose
} from '@/runtime/mobile-session-tab-close'
import { requestEditorFileClose } from '@/components/editor/editor-autosave'
import { flushPendingEditorBuffer } from '@/components/editor/editor-pending-flush'
import { needsSavePromptOnClose } from '@/store/slices/editor/buffers/editor-buffer-close-rule'
import {
  EDITOR_TAB_UNSAVED_DRAFT_ERROR,
  SESSION_TAB_CLOSE_CANCELED_ERROR,
  SESSION_TAB_CLOSE_FAILED_ERROR,
  SESSION_TAB_NOT_FOUND_ERROR,
  SESSION_TAB_CLOSE_TIMEOUT_ERROR
} from '../../../../shared/session-tab-close'
import {
  guardPinnedTabClose,
  isUnifiedTabPinned,
  resolvePinnedTabLabel
} from '../../store/pinned-tab-close-guard'
import { useAppStore } from '../../store'
import type { RuntimeMobileSessionTabMove } from '../../../../shared/runtime-types'
import {
  dropTabThroughLayoutOwner,
  type TabDrop
} from '@/components/tab-group/tab-group-layout-owner-commands'
import { resolveBrowserSessionTabTarget } from './browser-session-tab-target'
import { resolveWindowTabIdForHostTab } from './host-session-tab-target'

/** The editor file whose unsaved edits closing this tab would discard, or null. */
function findUnsavedSessionEditorFileId(worktreeId: string, tabId: string): string | null {
  const store = useAppStore.getState()
  const editor = resolveSessionTabEditorClose(store, worktreeId, tabId)
  if (!editor?.closesFile) {
    return null
  }
  const { fileId } = editor
  flushPendingEditorBuffer(store, fileId)
  return needsSavePromptOnClose(useAppStore.getState(), fileId) ? fileId : null
}

export function registerSessionTabIpcBridge(unsubs: (() => void)[]): void {
  unsubs.push(
    window.api.ui.onCloseSessionTab(({ tabId, worktreeId }) => {
      if (isLocalSessionTabCloseOwned(worktreeId, tabId)) {
        return
      }
      const localTabId = resolveWindowTabIdForHostTab(worktreeId, tabId)
      const store = useAppStore.getState()
      const browserTarget = resolveBrowserSessionTabTarget(store, worktreeId, localTabId)
      if (browserTarget) {
        guardPinnedTabClose({
          isPinned: isUnifiedTabPinned(store, worktreeId, browserTarget.workspaceId),
          tabLabel: resolvePinnedTabLabel(store, worktreeId, browserTarget.workspaceId),
          onClose: () => useAppStore.getState().closeBrowserTab(browserTarget.workspaceId),
          unsentNotes: hasUnsentBrowserNotes(store, browserTarget.workspaceId)
        })
        return
      }
      guardPinnedTabClose({
        isPinned: isUnifiedTabPinned(store, worktreeId, localTabId),
        tabLabel: resolvePinnedTabLabel(store, worktreeId, localTabId),
        onClose: () => {
          const unsavedFileId = findUnsavedSessionEditorFileId(worktreeId, localTabId)
          if (unsavedFileId !== null) {
            requestEditorFileClose(unsavedFileId)
            return
          }
          const currentStore = useAppStore.getState()
          closeMobileSessionTabInStore(currentStore, worktreeId, localTabId)
        }
      })
    })
  )

  unsubs.push(
    window.api.ui.onSessionTabCloseRequest(({ requestId, tabId, worktreeId, expiresAt, force }) => {
      const localTabId = resolveWindowTabIdForHostTab(worktreeId, tabId)
      const store = useAppStore.getState()
      const browserTarget = resolveBrowserSessionTabTarget(store, worktreeId, localTabId)
      let cancelConfirmation: (() => void) | undefined
      let timeout: ReturnType<typeof setTimeout> | undefined
      let settled = false
      const respond = (error?: string): void => {
        if (settled) {
          return
        }
        settled = true
        if (timeout !== undefined) {
          clearTimeout(timeout)
        }
        window.api.ui.respondSessionTabClose({ requestId, ...(error ? { error } : {}) })
      }
      if (expiresAt !== undefined) {
        timeout = setTimeout(
          () => {
            cancelConfirmation?.()
            respond(SESSION_TAB_CLOSE_TIMEOUT_ERROR)
          },
          Math.max(0, expiresAt - Date.now())
        )
      }
      const closeAndRespond = (): void => {
        if (expiresAt !== undefined && Date.now() >= expiresAt) {
          respond(SESSION_TAB_CLOSE_TIMEOUT_ERROR)
          return
        }
        try {
          if (browserTarget) {
            useAppStore.getState().closeBrowserTab(browserTarget.workspaceId)
            respond()
            return
          }
          // Refuse rather than prompt: whoever asked may be away from this window.
          if (!force && findUnsavedSessionEditorFileId(worktreeId, localTabId) !== null) {
            respond(EDITOR_TAB_UNSAVED_DRAFT_ERROR)
            return
          }
          const closed = closeMobileSessionTabInStore(
            useAppStore.getState(),
            worktreeId,
            localTabId
          )
          respond(closed ? undefined : SESSION_TAB_NOT_FOUND_ERROR)
        } catch (error) {
          respond(error instanceof Error ? error.message : SESSION_TAB_CLOSE_FAILED_ERROR)
        }
      }
      if (isLocalSessionTabCloseOwned(worktreeId, tabId)) {
        respond(
          expiresAt !== undefined && Date.now() >= expiresAt
            ? SESSION_TAB_CLOSE_TIMEOUT_ERROR
            : undefined
        )
        return
      }
      const visibleId = browserTarget?.workspaceId ?? localTabId
      cancelConfirmation = guardPinnedTabClose({
        isPinned: isUnifiedTabPinned(store, worktreeId, visibleId),
        tabLabel: resolvePinnedTabLabel(store, worktreeId, visibleId),
        onClose: closeAndRespond,
        onCancel: () => respond(SESSION_TAB_CLOSE_CANCELED_ERROR),
        unsentNotes: browserTarget ? hasUnsentBrowserNotes(store, browserTarget.workspaceId) : false
      })
    })
  )

  unsubs.push(
    window.api.ui.onMoveSessionTab((move) => {
      const { targetGroupId } = move
      const tabId = resolveWindowTabIdForHostTab(move.worktreeId, move.tabId)
      // Main moves the tab first, as for a tab-bar drag. A reorder names a whole
      // order, so it goes the reorder path below, which records it as main's moves.
      if (
        move.kind !== 'reorder' &&
        dropTabThroughLayoutOwner(move.worktreeId, tabDropOf({ ...move, tabId }))
      ) {
        return
      }
      const store = useAppStore.getState()
      if (move.kind === 'reorder') {
        store.reorderUnifiedTabs(
          targetGroupId,
          move.tabOrder.map((id) => resolveWindowTabIdForHostTab(move.worktreeId, id)),
          { projectedMoveTabId: tabId }
        )
        return
      }
      store.dropUnifiedTab(tabId, {
        groupId: targetGroupId,
        ...(move.kind === 'move-to-group' ? { index: move.index } : {}),
        ...(move.kind === 'split' ? { splitDirection: move.splitDirection } : {})
      })
    })
  )
}

function tabDropOf(move: Exclude<RuntimeMobileSessionTabMove, { kind: 'reorder' }>): TabDrop {
  const { tabId, targetGroupId: groupId } = move
  if (move.kind === 'split') {
    return { kind: 'split', tabId, groupId, direction: move.splitDirection }
  }
  return { kind: 'move', tabId, groupId, index: move.index }
}
