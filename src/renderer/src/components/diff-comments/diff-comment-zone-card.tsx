import type { RefObject } from 'react'
import type { Root } from 'react-dom/client'
import { getDiffCommentLineLabel } from '@/lib/diff-comment-compat'
import { formatDiffComments } from '@/lib/diff-comments-format'
import { TooltipProvider } from '@/components/ui/tooltip'
import { DiffCommentCard } from './DiffCommentCard'
import { DiffCommentDraftCard } from './DiffCommentDraftCard'
import type { DecoratedDiffComment } from './decorated-diff-comment'
import type { UnsavedNoteCard } from './diff-comment-card-focus'
import type { DiffCommentOpenEdits } from './diff-comment-open-edits'
import { NotesSendMenu, type NotesSendMenuScope } from '../editor/NotesSendMenu'
import { translate } from '@/i18n/i18n'

export function getRenderSignature(
  comment: DecoratedDiffComment,
  formatCommentPrompt?: (comment: DecoratedDiffComment) => string
): string {
  return JSON.stringify({
    body: comment.body,
    sentAt: comment.sentAt ?? null,
    author: comment.author ?? null,
    authorAvatarUrl: comment.authorAvatarUrl ?? null,
    createdAtLabel: comment.createdAtLabel ?? null,
    url: comment.url ?? null,
    canDelete: comment.canDelete ?? null,
    canEdit: comment.canEdit ?? null,
    sendPrompt: formatCommentPrompt ? formatCommentPrompt(comment) : null
  })
}

function getSingleCommentSendScopes(
  comment: DecoratedDiffComment,
  formatCommentPrompt?: (comment: DecoratedDiffComment) => string
): NotesSendMenuScope<DecoratedDiffComment>[] {
  return [
    {
      id: 'note',
      label: translate(
        'auto.components.diff.comments.useDiffCommentDecorator.995fa28b50',
        'This note'
      ),
      notes: comment.sentAt ? [] : [comment],
      formatPrompt: () =>
        formatCommentPrompt ? formatCommentPrompt(comment) : formatDiffComments([comment])
    }
  ]
}

// Callbacks arrive as refs so the rendered props keep the decorator's identity semantics.
export type DiffCommentZoneCardContext = {
  worktreeId: string
  filePath: string
  activeGroupId: string
  formatCommentPrompt?: (comment: DecoratedDiffComment) => string
  resizeZone: (commentId: string) => void
  openEdits: DiffCommentOpenEdits
  onDeleteCommentRef: RefObject<(commentId: string) => void>
  onUpdateCommentRef: RefObject<((commentId: string, body: string) => Promise<boolean>) | undefined>
}

export function renderDiffCommentZoneCard(
  root: Root,
  comment: DecoratedDiffComment,
  {
    worktreeId,
    filePath,
    activeGroupId,
    formatCommentPrompt,
    resizeZone,
    openEdits,
    onDeleteCommentRef,
    onUpdateCommentRef
  }: DiffCommentZoneCardContext
): void {
  root.render(
    // View zones are separate React roots outside the app root, so App.tsx context providers don't reach them.
    <TooltipProvider delayDuration={400}>
      <DiffCommentCard
        lineNumber={comment.lineNumber}
        startLine={comment.startLine}
        label={comment.author ? getDiffCommentLineLabel(comment).toLowerCase() : undefined}
        body={comment.body}
        sentAt={comment.sentAt}
        author={comment.author}
        createdAtLabel={comment.createdAtLabel}
        url={comment.url}
        onDelete={
          comment.canDelete === false ? undefined : () => onDeleteCommentRef.current(comment.id)
        }
        onSubmitEdit={
          onUpdateCommentRef.current && comment.canEdit !== false
            ? async (body) => {
                const fn = onUpdateCommentRef.current
                if (!fn) {
                  return false
                }
                return openEdits.save(comment.id, body, (savedBody) => fn(comment.id, savedBody))
              }
            : undefined
        }
        onContentResize={() => resizeZone(comment.id)}
        observeRenderedSize
        carriedEdit={{ commentId: comment.id, openEdits }}
        headerActions={
          worktreeId && comment.author === undefined ? (
            <NotesSendMenu
              worktreeId={worktreeId}
              groupId={activeGroupId}
              modeIdParts={['diff-comment-note', worktreeId, filePath, comment.id]}
              scopes={getSingleCommentSendScopes(comment, formatCommentPrompt)}
              targetModeLabel="This note"
              triggerClassName="quirky-diff-comment-edit"
              disabledTooltip="Note already sent"
            />
          ) : null
        }
      />
    </TooltipProvider>
  )
}

export type DiffCommentDraftCardContext = {
  placeholder?: string
  submitLabel?: string
  submittingLabel?: string
  initialBody?: string
  restored?: boolean
  noteCard?: UnsavedNoteCard
  onBodyChange?: (body: string) => void
  resizeZone: () => void
  onCancel: () => void
  onSubmit: (body: string) => Promise<boolean>
}

export function renderDiffCommentDraftCard(
  root: Root,
  draft: { lineNumber: number; startLine?: number },
  {
    placeholder,
    submitLabel,
    submittingLabel,
    initialBody,
    restored,
    noteCard,
    onBodyChange,
    resizeZone,
    onCancel,
    onSubmit
  }: DiffCommentDraftCardContext
): void {
  root.render(
    <TooltipProvider delayDuration={400}>
      <DiffCommentDraftCard
        lineNumber={draft.lineNumber}
        startLine={draft.startLine}
        placeholder={placeholder}
        submitLabel={submitLabel}
        submittingLabel={submittingLabel}
        initialBody={initialBody}
        restored={restored}
        noteCard={noteCard}
        onBodyChange={onBodyChange}
        onCancel={onCancel}
        onSubmit={onSubmit}
        onContentResize={resizeZone}
      />
    </TooltipProvider>
  )
}
