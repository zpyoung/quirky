import type { Worktree } from '../../../shared/worktree/types'
import {
  applyDiffCommentChanges,
  type DiffCommentChanges
} from '../../../shared/diff-comment-changes'
import { toRuntimeWorktreeSelector } from './runtime-worktree-selector'

type NoteWriteResult = {
  worktree: Worktree
  diffCommentChangesApplied?: true
  diffCommentDeliveryApplied?: true
}

export async function writeRuntimeWorktreeNoteChanges(
  worktreeId: string,
  changes: DiffCommentChanges,
  setWorktree: (params: Record<string, unknown>) => Promise<NoteWriteResult>
): Promise<Worktree> {
  const worktree = toRuntimeWorktreeSelector(worktreeId)
  const result = await setWorktree({ worktree, diffCommentChanges: changes })
  if (changes.removeDelivered?.length) {
    if (result.diffCommentDeliveryApplied && result.worktree?.id === worktreeId) {
      return result.worktree
    }
    throw new Error('The host could not safely clear delivered notes.')
  }
  if (result.diffCommentChangesApplied) {
    return result.worktree
  }
  if (result.worktree?.id !== worktreeId) {
    throw new Error('The workspace host did not return its review notes.')
  }
  // Older hosts ignore the delta. Apply it to the host's reply, not the renderer's stale list.
  const diffComments = applyDiffCommentChanges(result.worktree.diffComments, changes)
  return (await setWorktree({ worktree, diffComments })).worktree
}
