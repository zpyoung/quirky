import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { selectWorktreeDiffComments } from '@/store/worktree-diff-comments-selector'
import type { DiffComment } from '../../../../shared/diff-comment-types'

/** One file's review comments of the kind `accepts` picks, with the store actions that edit them. */
export function useFileReviewComments(
  worktreeId: string | null | undefined,
  filePath: string,
  accepts: (comment: DiffComment) => boolean
) {
  const addDiffComment = useAppStore((s) => s.addDiffComment)
  const deleteDiffComment = useAppStore((s) => s.deleteDiffComment)
  const updateDiffComment = useAppStore((s) => s.updateDiffComment)
  const scrollToDiffCommentId = useAppStore((s) => s.scrollToDiffCommentId)
  const setScrollToDiffCommentId = useAppStore((s) => s.setScrollToDiffCommentId)
  // Why: subscribe to the worktree's raw array, which is reference-stable across unrelated store
  // updates, and filter in a memo; a fresh `.filter(...)` selector would re-render every time.
  const worktreeComments = useAppStore((s): DiffComment[] | undefined =>
    selectWorktreeDiffComments(s, worktreeId)
  )
  const comments = useMemo(
    () => (worktreeComments ?? []).filter((c) => c.filePath === filePath && accepts(c)),
    [accepts, filePath, worktreeComments]
  )
  return {
    comments,
    addDiffComment,
    deleteDiffComment,
    updateDiffComment,
    scrollToDiffCommentId,
    setScrollToDiffCommentId
  }
}
