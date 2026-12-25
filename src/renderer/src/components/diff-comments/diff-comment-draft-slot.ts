import { useCallback, useState } from 'react'
import type { DiffCommentLineTarget } from './diff-comment-line-range'

export type CarriedDiffCommentDraft = { draft: DiffCommentLineTarget; body: string }

/** Unsaved text of a new note while no card shows it: its card was torn down, or its save failed. */
export class DiffCommentDraftSlot {
  pending: CarriedDiffCommentDraft | null = null
  private restoreFailedSave: ((carried: CarriedDiffCommentDraft) => boolean) | null = null

  /** The mounted diff takes a failed save directly; it returns false to leave the text pending. */
  attach(restoreFailedSave: (carried: CarriedDiffCommentDraft) => boolean): () => void {
    this.restoreFailedSave = restoreFailedSave
    return () => {
      if (this.restoreFailedSave === restoreFailedSave) {
        this.restoreFailedSave = null
      }
    }
  }

  returnFailedSave(carried: CarriedDiffCommentDraft): void {
    // Pending text is newer than the failed save, whose failure toast covers it.
    if (this.pending || this.restoreFailedSave?.(carried)) {
      return
    }
    this.pending = carried
  }
}

/** Draft slots for a list whose diff rows remount, held by the list and looked up by row. */
export function useDiffCommentDraftSlots(): (rowKey: string) => DiffCommentDraftSlot {
  const [slots] = useState(() => new Map<string, DiffCommentDraftSlot>())
  return useCallback(
    (rowKey) => {
      const existing = slots.get(rowKey)
      if (existing) {
        return existing
      }
      const created = new DiffCommentDraftSlot()
      slots.set(rowKey, created)
      return created
    },
    [slots]
  )
}
