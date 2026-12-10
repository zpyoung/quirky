import type { DiffComment } from './diff-comment-types'

export type DiffCommentChanges = {
  upsert: DiffComment[]
  remove: string[]
}

export function applyDiffCommentChanges(
  current: readonly DiffComment[] | undefined,
  changes: DiffCommentChanges
): DiffComment[] {
  const notes = new Map<string, DiffComment>()
  for (const note of current ?? []) {
    notes.set(note.id, note)
  }
  for (const note of changes.upsert) {
    notes.set(note.id, note)
  }
  for (const id of changes.remove) {
    notes.delete(id)
  }
  return [...notes.values()]
}
