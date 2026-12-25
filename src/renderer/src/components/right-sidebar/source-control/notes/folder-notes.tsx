import { useAppStore } from '@/store'
import { detectLanguage } from '@/lib/language-detect'
import { joinPath } from '@/lib/path'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import type { DiffComment } from '../../../../../../shared/diff-comment-types'
import { ClearNotesDialog } from './clear-notes-dialog'
import { SourceControlNotesShelf } from './notes-shelf'
import { useSourceControlDiffCommentNotes } from './use-diff-comment-notes'

/** The review notes of a workspace that is a folder. It has no diff, so a note opens its file. */
export function FolderNotes({
  workspaceId,
  folderPath
}: {
  workspaceId: string
  folderPath: string
}): React.JSX.Element | null {
  const activeGroupId = useAppStore((s) => s.activeGroupIdByWorktree[workspaceId])
  const clearDiffComments = useAppStore((s) => s.clearDiffComments)
  const clearDiffCommentsForFile = useAppStore((s) => s.clearDiffCommentsForFile)
  const deleteDiffComment = useAppStore((s) => s.deleteDiffComment)
  const openFile = useAppStore((s) => s.openFile)
  const setEditorViewMode = useAppStore((s) => s.setEditorViewMode)
  const setMarkdownViewMode = useAppStore((s) => s.setMarkdownViewMode)
  const notes = useSourceControlDiffCommentNotes({
    activeWorktreeId: workspaceId,
    clearDiffComments,
    clearDiffCommentsForFile
  })

  const openNote = ({ filePath: relativePath, lineNumber }: DiffComment): void => {
    const filePath = joinPath(folderPath, relativePath)
    const language = detectLanguage(relativePath)
    const fileId = openFile({
      filePath,
      relativePath,
      worktreeId: workspaceId,
      language,
      mode: 'edit'
    })
    setEditorViewMode(fileId, 'edit')
    if (language === 'markdown') {
      setMarkdownViewMode(fileId, 'source')
    }
    scheduleEditorLineReveal(useAppStore.getState, filePath, lineNumber, 1, fileId)
  }

  if (notes.diffCommentCount === 0) {
    return null
  }
  return (
    <>
      <SourceControlNotesShelf
        activeWorktreeId={workspaceId}
        activeGroupId={activeGroupId}
        diffCommentsForActive={notes.diffCommentsForActive}
        diffCommentCount={notes.diffCommentCount}
        diffCommentsExpanded={notes.diffCommentsExpanded}
        setDiffCommentsExpanded={notes.setDiffCommentsExpanded}
        diffCommentsCopied={notes.diffCommentsCopied}
        handleCopyDiffComments={notes.handleCopyDiffComments}
        setPendingDiffCommentsClear={notes.setPendingDiffCommentsClear}
        deleteDiffComment={deleteDiffComment}
        handleOpenComment={openNote}
      />
      <ClearNotesDialog
        open={notes.resolvedPendingDiffCommentsClear !== null}
        description={notes.pendingDiffCommentsClearDescription}
        count={notes.pendingDiffCommentsClearCount}
        isClearing={notes.isClearingDiffComments}
        onDismiss={() => notes.setPendingDiffCommentsClear(null)}
        onConfirm={() => void notes.handleConfirmDiffCommentsClear()}
      />
    </>
  )
}
