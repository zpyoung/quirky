import type { AppState } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import { canAutoSaveOpenFile } from './editor-autosave'
import { editorModelSiblingTabs } from './editor-save-disk-precondition'
import { noteEditorConflictReport } from './editor-conflict-report-count'

// Why: the changed-on-disk mark has one rule — dirty, banner-capable tab —
// but three writers (the watch hook at fs-event time, the autosave
// controller's notification backstop, and the restored-tab conflict scan).
// Centralizing keeps the rule from drifting; each writer keeps its own
// echo/eligibility guard at the call site. A code record is dirty when any of
// its views is, and the mark reaches all of them.
export function markFileChangedOnDisk(
  state: AppState,
  file: OpenFile,
  _options: { connectionId: string | undefined; origin: 'live' | 'restore' }
): void {
  noteEditorConflictReport(file.filePath)
  const tabs = state.openFiles.some((tab) => tab.id === file.id)
    ? editorModelSiblingTabs(state, file)
    : [file]
  if (!tabs.some((tab) => tab.isDirty) || !canAutoSaveOpenFile(file)) {
    return
  }
  state.setExternalMutation(file.id, 'changed')
}
