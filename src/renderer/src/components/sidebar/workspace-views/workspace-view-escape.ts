import { ALL_WORKSPACE_VIEW_ID } from '../../../../../shared/workspace-view/workspace-view-ui'

export type WorkspaceViewEscapeInputs = {
  selection: { selectedWorktreeIds: ReadonlySet<string>; clearSelection: () => void }
  view: { kind: 'all' | 'needs-you' | 'saved'; viewId: string; isChanged: boolean }
  /** Clears All's filters, or throws a saved view's unsaved edits away. */
  revertView: () => void
  switchToAll: () => void
}

/**
 * Esc on the sidebar list, one step at a time: the selection, then the filters or a saved view's
 * unsaved edits, then back to All. Returns whether it consumed the key.
 */
export function handleWorkspaceViewEscape(inputs: WorkspaceViewEscapeInputs): boolean {
  const { selection, view } = inputs
  if (selection.selectedWorktreeIds.size > 0) {
    selection.clearSelection()
    return true
  }
  if (view.kind !== 'needs-you' && view.isChanged) {
    inputs.revertView()
    return true
  }
  if (view.viewId !== ALL_WORKSPACE_VIEW_ID) {
    inputs.switchToAll()
    return true
  }
  return false
}
