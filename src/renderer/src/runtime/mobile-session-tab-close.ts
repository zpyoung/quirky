import {
  isEditorFileShownInAnotherTab,
  isEditorTabContentType
} from '@/store/slices/editor/tabs/editor-tab-content-type'
import type { AppState } from '../store/types'
import {
  notifyHostOfMirroredEditorClose,
  type MirroredEditorCloseState
} from './close-mirrored-editor-tab'

export function closeMobileSessionTabInStore(
  store: MirroredEditorCloseState & Pick<AppState, 'closeFile' | 'closeUnifiedTab'>,
  worktreeId: string,
  tabId: string
): boolean {
  const tabs = store.unifiedTabsByWorktree[worktreeId] ?? []
  const addressedTab = tabs.find((tab) => tab.id === tabId)
  const unifiedTab = addressedTab ?? tabs.find((tab) => tab.entityId === tabId)
  if (unifiedTab && isEditorTabContentType(unifiedTab.contentType)) {
    // A file id names the whole file; a tab id names one view of it.
    if (addressedTab && isEditorFileShownInAnotherTab(tabs, addressedTab.entityId, tabId)) {
      notifyHostOfMirroredEditorClose(store, worktreeId, addressedTab.entityId, tabId)
      return store.closeUnifiedTab(tabId) !== null
    }
    store.closeFile(unifiedTab.entityId)
    return true
  }

  const fallbackFile = store.openFiles.find(
    (file) => file.worktreeId === worktreeId && file.id === tabId
  )
  if (fallbackFile) {
    // Why: mobile may receive fallback file-id tabs from openFiles after the
    // unified tab wrapper has already closed; close the source file too.
    store.closeFile(fallbackFile.id)
    return true
  }

  return store.closeUnifiedTab(tabId) !== null
}
