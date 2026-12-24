import type { AppState } from '../store/types'

const EDITOR_SESSION_CONTENT_TYPES = new Set(['editor', 'diff', 'conflict-review', 'check-details'])

/** The open file a session tab id names, or null when the tab is not an editor. */
export function resolveSessionTabEditorFileId(
  store: Pick<AppState, 'unifiedTabsByWorktree' | 'openFiles'>,
  worktreeId: string,
  tabId: string
): string | null {
  const unifiedTab = (store.unifiedTabsByWorktree[worktreeId] ?? []).find(
    (tab) => tab.id === tabId || tab.entityId === tabId
  )
  if (unifiedTab && EDITOR_SESSION_CONTENT_TYPES.has(unifiedTab.contentType)) {
    return unifiedTab.entityId
  }
  // Why: mobile may receive fallback file-id tabs from openFiles after the
  // unified tab wrapper has already closed; close the source file too.
  return (
    store.openFiles.find((file) => file.worktreeId === worktreeId && file.id === tabId)?.id ?? null
  )
}

export function closeMobileSessionTabInStore(
  store: Pick<AppState, 'unifiedTabsByWorktree' | 'openFiles' | 'closeFile' | 'closeUnifiedTab'>,
  worktreeId: string,
  tabId: string
): boolean {
  const editorFileId = resolveSessionTabEditorFileId(store, worktreeId, tabId)
  if (editorFileId !== null) {
    store.closeFile(editorFileId)
    return true
  }

  return store.closeUnifiedTab(tabId) !== null
}
