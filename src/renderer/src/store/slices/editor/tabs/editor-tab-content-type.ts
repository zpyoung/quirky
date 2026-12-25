import type { Tab } from '../../../../../../shared/tab-types'
import type { OpenFile } from '../types/open-file'

export type EditorTabContentType = Extract<
  Tab['contentType'],
  'editor' | 'diff' | 'conflict-review' | 'check-details'
>

export function isEditorTabContentType(
  contentType: Tab['contentType']
): contentType is EditorTabContentType {
  return (
    contentType === 'editor' ||
    contentType === 'diff' ||
    contentType === 'conflict-review' ||
    contentType === 'check-details'
  )
}

/** Whether a tab other than `tabId` shows the file, so closing `tabId` must keep the file open. */
export function isEditorFileShownInAnotherTab(
  tabs: readonly Tab[] | undefined,
  fileId: string,
  tabId: string
): boolean {
  return (tabs ?? []).some(
    (tab) => tab.id !== tabId && tab.entityId === fileId && isEditorTabContentType(tab.contentType)
  )
}

/** Editor tabs with no file behind them: their path is a synthetic id, never a workspace path. */
export function isVirtualEditorFile(file: Pick<OpenFile, 'mode'>): boolean {
  return file.mode === 'check-details' || file.mode === 'git-graph' || file.mode === 'turn-changes'
}

export function editorTabContentTypeForMode(mode: OpenFile['mode']): EditorTabContentType {
  if (mode === 'turn-changes') {
    // a `diff` tab is dropped at hydration, so no restart leaves an empty one behind
    return 'diff'
  }
  return mode === 'conflict-review' || mode === 'check-details' || mode === 'diff' ? mode : 'editor'
}
