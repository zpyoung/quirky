import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor'
import { editorPathHoldKey } from '@/components/editor/editor-autosave-holds'
import {
  trackEditorBaselineRestamp,
  waitForEditorBaselineRestamp
} from '@/components/editor/editor-save-disk-precondition'
import { withEditorFileWriteLock } from '@/components/editor/editor-file-write-lock'
import { UNSAVED_TEXT_HOLD_MS } from '../../../../shared/unsaved-text/unsaved-text-protocol'

/**
 * Makes every save of these tabs, automatic or asked for, wait until the returned release runs,
 * ten seconds at most. The editor's save queue already waits for a tab's pending disk baseline.
 */
export function holdEditorSaves(fileIds: readonly string[]): () => void {
  let release = (): void => {}
  const released = new Promise<void>((resolve) => {
    const expiry = setTimeout(resolve, UNSAVED_TEXT_HOLD_MS)
    release = () => {
      clearTimeout(expiry)
      resolve()
    }
  })
  for (const fileId of fileIds) {
    const pending = Promise.all([waitForEditorBaselineRestamp(fileId), released])
    trackEditorBaselineRestamp(
      fileId,
      pending.then(() => undefined)
    )
  }
  return release
}

/** Resolves once the writes already running on these tabs' files have finished. */
export async function drainEditorWrites(
  state: AppState,
  files: readonly OpenFile[]
): Promise<void> {
  // Why: a save that saw no hold reaches the write lock a few microtasks later.
  await new Promise((resolve) => setTimeout(resolve, 0))
  await Promise.all(
    files.map((file) =>
      withEditorFileWriteLock(editorPathHoldKey(state, file, file.filePath), async () => {})
    )
  )
}
