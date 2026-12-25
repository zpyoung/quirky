import { useAppStore, type AppState } from '@/store'
import type { OpenFile } from '@/store/slices/editor'
import { applyEditorBufferText } from './editor-buffer-adapter'
import { stampCleanTabDiskBaseline } from './editor-clean-tab-disk-baseline'
import { flushPendingEditorBuffer } from './editor-pending-flush'
import { updateIpynbCellRuns } from './ipynb-cell-mutations'
import { resolveNotebookExecutionHost } from './ipynb-execution-host'
import { toStoredOutputs } from './ipynb-kernel-outputs'
import { getCellRun, getSession, uncommittedRunKeys, updateSession } from './ipynb-kernel-store'
import { parseIpynb } from './ipynb-parse'
import { getIpynbCellKey } from './ipynb-source-drafts'
import { readDisk } from './reload-from-disk/editor-reload-tab-state'

const mountedViewers = new Map<symbol, string>()

/** A mounted viewer commits its notebook's runs itself, together with text still being typed. */
export function registerNotebookViewer(filePath: string): () => void {
  const viewer = Symbol()
  mountedViewers.set(viewer, filePath)
  return () => {
    mountedViewers.delete(viewer)
  }
}

function markRunCommitted(filePath: string, key: string): void {
  updateSession(filePath, ({ runs }) => {
    const run = runs[key]
    return run ? { runs: { ...runs, [key]: { ...run, outputs: [], committed: true } } } : {}
  })
}

/** Moves the finished runs `keys` out of the kernel session; returns `content` holding their outputs. */
export function commitRunsToContent(filePath: string, keys: string[], content: string): string {
  let nextContent = content
  try {
    const cells = parseIpynb(content).cells
    const updates: Parameters<typeof updateIpynbCellRuns>[1] = []
    for (const key of keys) {
      const run = getCellRun(filePath, key)
      const index = cells.findIndex((cell, cellIndex) => getIpynbCellKey(cell, cellIndex) === key)
      if (run && index !== -1) {
        updates.push({
          index,
          outputs: toStoredOutputs(run.outputs),
          executionCount: run.executionCount
        })
      }
    }
    nextContent = updateIpynbCellRuns(content, updates)
  } catch {
    // An unparseable document has no cells to take outputs; drop them.
  }
  for (const key of keys) {
    markRunCommitted(filePath, key)
  }
  return nextContent
}

function hiddenNotebookTab(state: AppState, filePath: string): OpenFile | undefined {
  return state.openFiles.find(
    (file) =>
      file.filePath === filePath &&
      file.mode === 'edit' &&
      file.readOnly !== true &&
      // Why: another host's tab can have the same path, but kernels run only local files.
      resolveNotebookExecutionHost(state, file.worktreeId) === 'local'
  )
}

/**
 * Puts finished runs in the unsaved text of a notebook no viewer shows, so closing it or quitting
 * asks to save them.
 */
export async function commitRunsWithoutViewer(filePath: string): Promise<void> {
  const awaitsCommit = (): boolean =>
    ![...mountedViewers.values()].includes(filePath) &&
    uncommittedRunKeys(getSession(filePath)).length > 0
  if (!awaitsCommit()) {
    return
  }
  const opened = hiddenNotebookTab(useAppStore.getState(), filePath)
  if (!opened) {
    return
  }
  flushPendingEditorBuffer(useAppStore.getState(), opened.id)
  const state = useAppStore.getState()
  // Why a failed read is fine: the runs stay in the session for the next viewer to commit.
  const disk =
    state.editorDrafts[opened.id] === undefined
      ? await readDisk(state, opened).catch(() => null)
      : null
  // Why again: during the read the tab may have closed, gained a viewer or taken a draft.
  const file = hiddenNotebookTab(useAppStore.getState(), filePath)
  if (!file || !awaitsCommit()) {
    return
  }
  let content = useAppStore.getState().editorDrafts[file.id]
  if (content === undefined) {
    if (!disk || disk.isBinary) {
      return
    }
    content = disk.content
    stampCleanTabDiskBaseline(file.id, disk)
  }
  const nextContent = commitRunsToContent(
    filePath,
    uncommittedRunKeys(getSession(filePath)),
    content
  )
  if (nextContent === content) {
    return
  }
  useAppStore.getState().setEditorDraft(file.id, nextContent)
  applyEditorBufferText(useAppStore.getState(), file, nextContent)
  useAppStore.getState().markFileDirty(file.id, true)
}
