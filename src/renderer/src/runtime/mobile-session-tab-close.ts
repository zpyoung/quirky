import {
  isEditorFileShownInAnotherTab,
  isEditorTabContentType
} from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { AppState } from '../store/types'
import {
  notifyHostOfMirroredEditorClose,
  type MirroredEditorCloseState
} from './close-mirrored-editor-tab'

/** What closing a session tab does to its editor file, or null when the tab is not an editor. */
export function resolveSessionTabEditorClose(
  store: Pick<MirroredEditorCloseState, 'unifiedTabsByWorktree' | 'openFiles'>,
  worktreeId: string,
  tabId: string
): { fileId: string; closesFile: boolean } | null {
  const tabs = store.unifiedTabsByWorktree[worktreeId] ?? []
  const addressedTab = tabs.find((tab) => tab.id === tabId)
  const unifiedTab = addressedTab ?? tabs.find((tab) => tab.entityId === tabId)
  if (unifiedTab && isEditorTabContentType(unifiedTab.contentType)) {
    const fileId = unifiedTab.entityId
    // A file id names the whole file; a tab id names one view of it.
    return {
      fileId,
      closesFile: !addressedTab || !isEditorFileShownInAnotherTab(tabs, fileId, tabId)
    }
  }
  // Why: mobile may receive fallback file-id tabs from openFiles after the
  // unified tab wrapper has already closed; close the source file too.
  return store.openFiles.some((file) => file.worktreeId === worktreeId && file.id === tabId)
    ? { fileId: tabId, closesFile: true }
    : null
}

export function closeMobileSessionTabInStore(
  store: MirroredEditorCloseState & Pick<AppState, 'closeFile' | 'closeUnifiedTab'>,
  worktreeId: string,
  tabId: string
): boolean {
  const editor = resolveSessionTabEditorClose(store, worktreeId, tabId)
  if (editor?.closesFile) {
    store.closeFile(editor.fileId)
    return true
  }
  if (editor) {
    notifyHostOfMirroredEditorClose(store, worktreeId, editor.fileId, tabId)
  }
  return store.closeUnifiedTab(tabId) !== null
}
