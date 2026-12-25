import { useCallback, useId, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import {
  AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY,
  AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session-runtime-capabilities'
import { turnUndoRows } from '../../../../../shared/turn-undo-card'
import type { TurnChangesReview } from '../../../../../shared/turn-changes-review'
import type { RenderItemOf } from '../chat-turns'
import { useChatTurnEnv } from '../turn/chat-turn-env'
import { viewOnlyWords } from '../turn-changes-tab/turn-changes-wording'
import { Delta } from './Card'
import { fileCountLabel } from './turn-changes-card-labels'
import { rememberTurnPatch, useRevertedTurnFiles } from './turn-changes-reverted'
import { TurnChangesCardNote } from './TurnChangesCardNote'
import { TurnChangesCommentBar } from './TurnChangesCommentBar'
import { TurnChangesFileRow } from './TurnChangesFileRow'
import { turnCommentKey } from './turn-comment-store'
import { undoReasonWords } from './turn-undo-wording'
import { TurnUndoDialog } from './TurnUndoDialog'
import { TurnUndoButton, TurnUndoNote, TurnUndoSection } from './TurnUndoSection'
import { useTurnUndo } from './use-turn-undo'

const FILES_BEFORE_SHOW_ALL = 4

function changedCountLabel(count: number): string {
  return count === 1
    ? translate('components.chat.cards.turnFileCountOne', '{{count}} file changed', { count })
    : translate('components.chat.cards.turnFileCountMany', '{{count}} files changed', { count })
}

/** Opens the turn in its tab; nothing where there is no patch to show or no workspace for a tab. */
function OpenTurnButton({
  item,
  review
}: {
  item: RenderItemOf<'turn-changes'>
  review: TurnChangesReview
}): React.JSX.Element | null {
  const { sessionId, target, worktreeId, hostServesV1ChatMethods } = useChatTurnEnv()
  const openTurnChangesTab = useAppStore((state) => state.openTurnChangesTab)
  const capability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY
  )
  const { turnId, source, files } = item.body
  if (
    review.viewOnly === 'expired' ||
    source !== 'git-tree' ||
    !hostServesV1ChatMethods ||
    !worktreeId ||
    files.length === 0
  ) {
    return null
  }
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className="shrink-0"
      onClick={() => openTurnChangesTab({ target, sessionId, turnId, worktreeId })}
    >
      {capability === 'supported' && review.viewOnly === undefined
        ? translate('components.chat.cards.review', 'Review')
        : translate('components.chat.cards.viewDiff', 'View diff')}
    </Button>
  )
}

/**
 * What one turn changed, for a turn the host says can be reviewed. One or two files take a line
 * that opens to show them; more are listed under a heading, the first few until asked for all.
 */
export function TurnChangesReviewCard({
  item,
  review
}: {
  item: RenderItemOf<'turn-changes'>
  review: TurnChangesReview
}): React.JSX.Element | null {
  const { sessionId, target, hostServesV1ChatMethods } = useChatTurnEnv()
  const { turnId, source, files } = item.body
  const undoCapability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_TURN_UNDO_RUNTIME_CAPABILITY
  )
  const flow = useTurnUndo(target, sessionId, turnId)
  const commentKey = turnCommentKey(sessionId, turnId)
  const [open, setOpen] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const listId = useId()
  const revertedFiles = useRevertedTurnFiles({
    turnKey: commentKey,
    sessionId,
    turnId,
    files,
    reverted: review.reverted
  })
  const onPatchRead = useCallback(
    (path: string, patch: string, truncated: boolean) =>
      rememberTurnPatch(commentKey, path, patch, truncated),
    [commentKey]
  )
  const unlisted = review.viewOnly === 'not-git' && review.commandRan
  const expired = review.viewOnly === 'expired'
  if (files.length === 0 && !unlisted) {
    return null
  }
  const undo =
    review.undo && !expired && undoCapability === 'supported'
      ? turnUndoRows(files, review.undo, revertedFiles)
      : null
  // With nothing of Pi's to list apart, the card stays one list.
  const sections = undo && undo.pi.length > 0 ? undo : null
  const reasons = new Map(undo?.others.map(({ file, reason }) => [file.path, reason]))
  const wholeTurnReason =
    undo && !sections
      ? (['not-saved', 'expired'] as const).find((reason) =>
          undo.others.every((other) => other.reason === undefined || other.reason === reason)
        )
      : undefined
  const allReverted =
    files.length > 0 &&
    revertedFiles.size === files.length &&
    !(sections?.isOpen || sections?.pi.some(({ state }) => state === 'undone'))
  const small = (sections ? sections.pi.length + sections.others.length : files.length) <= 2
  const added = files.reduce((sum, file) => sum + (file.added ?? 0), 0)
  const removed = files.reduce((sum, file) => sum + (file.removed ?? 0), 0)
  const known = files.some((file) => file.added !== undefined || file.removed !== undefined)
  const rows = (shown: typeof files): React.JSX.Element => (
    <ul className="flex flex-col border-t border-border px-2 py-1 [overflow-wrap:anywhere]">
      {shown.map((file) => (
        <TurnChangesFileRow
          key={file.path}
          file={file}
          turnId={turnId}
          expandable={!expired && source === 'git-tree' && hostServesV1ChatMethods}
          commentKey={commentKey}
          reverted={revertedFiles.has(file.path)}
          {...(!wholeTurnReason && reasons.get(file.path)
            ? { detail: undoReasonWords(reasons.get(file.path)) }
            : {})}
          onPatchRead={onPatchRead}
        />
      ))}
    </ul>
  )
  const listed = (all: boolean): React.JSX.Element =>
    sections ? (
      <>
        <TurnUndoSection
          rows={all ? sections.pi : sections.pi.slice(0, FILES_BEFORE_SHOW_ALL)}
          flow={flow}
          rowProps={{ turnId, commentKey, onPatchRead }}
          expandable={source === 'git-tree' && hostServesV1ChatMethods}
          offersAll={!small && sections.isOpen}
          reverted={revertedFiles}
        />
        {sections.others.length > 0 && (
          <section
            aria-label={translate('components.chat.turnChanges.title', 'Changed during this turn')}
          >
            <h4 className="border-t border-border px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">
              {translate('components.chat.turnChanges.title', 'Changed during this turn')}
            </h4>
            {rows(
              sections.others
                .map(({ file }) => file)
                .slice(0, all ? undefined : FILES_BEFORE_SHOW_ALL)
            )}
          </section>
        )}
      </>
    ) : (
      rows(all ? files : files.slice(0, FILES_BEFORE_SHOW_ALL))
    )
  const hasMore = sections
    ? Math.max(sections.pi.length, sections.others.length) > FILES_BEFORE_SHOW_ALL
    : files.length > FILES_BEFORE_SHOW_ALL
  return (
    <article
      aria-label={
        files.length === 0
          ? translate('components.chat.cards.changesLabel', 'Changes')
          : translate('components.chat.cards.changesAria', 'Changes: {{files}}', {
              files: fileCountLabel(files.length)
            })
      }
      className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border bg-card text-sm text-card-foreground"
    >
      {files.length > 0 && (
        <div className="flex min-w-0 items-center gap-2 px-3 py-1.5">
          {small ? (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={listId}
              onClick={() => setOpen((shown) => !shown)}
              className="flex min-w-0 items-center gap-2 rounded-md text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight
                className={cn(
                  'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
                  open && 'rotate-90'
                )}
                aria-hidden="true"
              />
              <span className="truncate font-medium">{changedCountLabel(files.length)}</span>
              {known && <Delta added={added} removed={removed} />}
            </button>
          ) : (
            <h3 className="min-w-0 truncate font-medium">
              {sections
                ? changedCountLabel(files.length)
                : translate('components.chat.turnChanges.title', 'Changed during this turn')}
            </h3>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {flow.isSlow && flow.step.at === 'checking' && (
              <LoadingSpinner className="size-3.5 text-muted-foreground" />
            )}
            {small && sections?.isOpen && <TurnUndoButton flow={flow} />}
            <OpenTurnButton item={item} review={review} />
          </div>
        </div>
      )}
      {!small && listed(showAll)}
      {small && files.length > 0 && <div id={listId}>{open && listed(true)}</div>}
      {!showAll && !small && hasMore && (
        <div className="border-t border-border px-2 py-1">
          <Button type="button" variant="ghost" size="xs" onClick={() => setShowAll(true)}>
            {translate('components.chat.cards.showAllFiles', 'Show all {{count}}', {
              count: files.length
            })}
          </Button>
        </div>
      )}
      {sections && <TurnUndoNote rows={sections.pi} isOpen={sections.isOpen} />}
      {undo && !sections && (
        <TurnChangesCardNote>
          {translate(
            'components.chat.turnUndo.notAvailable',
            "Undo isn't available for this turn."
          )}
          {wholeTurnReason && ` ${undoReasonWords(wholeTurnReason)}`}
        </TurnChangesCardNote>
      )}
      {allReverted && (
        <TurnChangesCardNote>
          {translate('components.chat.cards.allChangesReverted', 'All changes were reverted.')}
        </TurnChangesCardNote>
      )}
      {expired && (
        <TurnChangesCardNote>{viewOnlyWords('expired', review.commandRan)}</TurnChangesCardNote>
      )}
      {unlisted ? (
        <TurnChangesCardNote>{viewOnlyWords('not-git', true)}</TurnChangesCardNote>
      ) : (
        review.commandRan &&
        (!sections || sections.others.length > 0) && (
          <TurnChangesCardNote>
            {translate(
              'components.chat.cards.turnCommandRan',
              "A command ran in this turn. Quirky can't tell who made these changes."
            )}
          </TurnChangesCardNote>
        )
      )}
      <div className="px-3 pb-2 empty:hidden">
        <TurnChangesCommentBar commentKey={commentKey} />
      </div>
      <TurnUndoDialog flow={flow} files={files} />
    </article>
  )
}
