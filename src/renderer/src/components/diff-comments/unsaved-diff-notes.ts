import { useCallback, useState } from 'react'
import { keptDraftSlot, type DiffCommentDraftSlot } from './diff-comment-draft-slot'
import { DiffCommentOpenEdits } from './diff-comment-open-edits'

/** Unsaved note text of one diff row, held above it because the row remounts. Row keys name their diff. */
export type UnsavedDiffNotes = { draftSlot: DiffCommentDraftSlot; openEdits: DiffCommentOpenEdits }

/** Per row, not per file or note: staged and unstaged rows show the same note twice. */
export function useUnsavedDiffNotesByRow(): (rowKey: string) => UnsavedDiffNotes {
  const [notesByRow] = useState(() => new Map<string, UnsavedDiffNotes>())
  return useCallback(
    (rowKey) => {
      const existing = notesByRow.get(rowKey)
      if (existing) {
        return existing
      }
      const created = {
        draftSlot: keptDraftSlot(rowKey),
        openEdits: new DiffCommentOpenEdits()
      }
      notesByRow.set(rowKey, created)
      return created
    },
    [notesByRow]
  )
}
