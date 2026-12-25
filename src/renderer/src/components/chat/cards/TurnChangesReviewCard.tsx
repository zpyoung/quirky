import { useCallback, useId, useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/structured-agent-session-host-capability'
import { cn } from '@/lib/utils'
import { useAppStore } from '@/store'
import { AGENT_SESSION_TURN_REVERT_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session-runtime-capabilities'
import type { TurnChangesReview } from '../../../../../shared/turn-changes-review'
import type { RenderItemOf } from '../chat-turns'
import { useChatTurnEnv } from '../turn/chat-turn-env'
import { viewOnlyWords } from '../turn-changes-tab/turn-changes-wording'
import { Delta } from './Card'
import { fileCountLabel } from './turn-changes-card-labels'
import { rememberTurnPatch, useReadTurnHunks, useRevertedTurnFiles } from './turn-changes-reverted'
import { arePassagesReverted, type CitedPassages } from './cited-patch-lines'
import { TurnBehaviorReview } from './TurnBehaviorReview'
import { TurnChangesCommentBar } from './TurnChangesCommentBar'
import { TurnChangesFileRow } from './TurnChangesFileRow'
import { readTurnDrafts, turnCommentKey } from './turn-comment-store'

const FILES_BEFORE_SHOW_ALL = 4

function isBeyondFirstFiles(
  files: RenderItemOf<'turn-changes'>['body']['files'],
  path: string
): boolean {
  return files.findIndex((file) => file.path === path) >= FILES_BEFORE_SHOW_ALL
}

function changedCountLabel(count: number): string {
  return count === 1
    ? translate('components.chat.cards.turnFileCountOne', '{{count}} file changed', { count })
    : translate('components.chat.cards.turnFileCountMany', '{{count}} files changed', { count })
}

function Note({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <p className="border-t border-border px-3 py-1.5 text-xs text-muted-foreground first:border-t-0">
      {children}
    </p>
  )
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
      className="ml-auto shrink-0"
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
  const { sessionId, target, hostServesV1ChatMethods, newestChangesTurnId, markdown } =
    useChatTurnEnv()
  const { turnId, source, files } = item.body
  const commentKey = turnCommentKey(sessionId, turnId)
  const [open, setOpen] = useState(() => readTurnDrafts(commentKey).length > 0)
  const [showAll, setShowAll] = useState(() =>
    readTurnDrafts(commentKey).some(({ path }) => isBeyondFirstFiles(files, path))
  )
  const [cited, setCited] = useState<CitedPassages | null>(null)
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
  const hunks = useReadTurnHunks(commentKey)
  const revertedIds = useMemo(() => new Set(review.reverted), [review.reverted])
  const expandable =
    review.viewOnly !== 'expired' && source === 'git-tree' && hostServesV1ChatMethods
  const showInDiff = useCallback(
    (next: CitedPassages) => {
      setOpen(true)
      if (isBeyondFirstFiles(files, next.path)) {
        setShowAll(true)
      }
      setCited(next)
    },
    [files]
  )
  const unlisted = review.viewOnly === 'not-git' && review.commandRan
  const expired = review.viewOnly === 'expired'
  if (files.length === 0 && !unlisted) {
    return null
  }
  const small = files.length <= 2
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
          expandable={expandable}
          commentKey={commentKey}
          reverted={revertedFiles.has(file.path)}
          cited={cited?.path === file.path ? cited : null}
          onPatchRead={onPatchRead}
        />
      ))}
    </ul>
  )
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
              {translate('components.chat.turnChanges.title', 'Changed during this turn')}
            </h3>
          )}
          <OpenTurnButton item={item} review={review} />
        </div>
      )}
      {!small && rows(showAll ? files : files.slice(0, FILES_BEFORE_SHOW_ALL))}
      {small && files.length > 0 && <div id={listId}>{open && rows(files)}</div>}
      {!showAll && files.length > FILES_BEFORE_SHOW_ALL && (
        <div className="border-t border-border px-2 py-1">
          <Button type="button" variant="ghost" size="xs" onClick={() => setShowAll(true)}>
            {translate('components.chat.cards.showAllFiles', 'Show all {{count}}', {
              count: files.length
            })}
          </Button>
        </div>
      )}
      <TurnBehaviorReview
        target={target}
        sessionId={sessionId}
        body={item.body}
        review={review}
        automatic={newestChangesTurnId === turnId}
        canShowDiffs={expandable}
        onShowInDiff={showInDiff}
        onOpenFile={markdown.assets?.openFile}
        isReverted={(passages) =>
          arePassagesReverted(passages, {
            isFileReverted: (path) => revertedFiles.has(path),
            hunksOf: (path) => hunks?.get(path),
            reverted: revertedIds
          })
        }
        className="border-t border-border px-3 py-1.5"
      />
      {files.length > 0 && revertedFiles.size === files.length && (
        <Note>
          {translate('components.chat.cards.allChangesReverted', 'All changes were reverted.')}
        </Note>
      )}
      {expired && <Note>{viewOnlyWords('expired', review.commandRan)}</Note>}
      {unlisted ? (
        <Note>{viewOnlyWords('not-git', true)}</Note>
      ) : (
        review.commandRan && (
          <Note>
            {translate(
              'components.chat.cards.turnCommandRan',
              "A command ran in this turn. Quirky can't tell who made these changes."
            )}
          </Note>
        )
      )}
      <div className="px-3 pb-2 empty:hidden">
        <TurnChangesCommentBar commentKey={commentKey} />
      </div>
    </article>
  )
}
