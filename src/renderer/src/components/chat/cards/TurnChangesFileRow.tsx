import { useCallback, useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { TurnChangesFile } from '../../../../../shared/agent-session-journal-v1-items'
import type { AgentSessionTurnDiffResult } from '../../../../../shared/rpc-contract/structured-agent-session-params'
import { Button } from '@/components/ui/button'
import { readStructuredAgentSessionTurnDiff } from '@/runtime/structured-agent-session-v1-chat-client'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { useChatTurnEnv } from '../turn/chat-turn-env'
import { Delta } from './Card'
import { DiffPane } from './DiffPane'
import { commentCountLabel } from './turn-changes-card-labels'
import type { CitedPassages } from './cited-patch-lines'
import { readTurnDrafts, useTurnComments } from './turn-comment-store'

const STATUS_LETTERS: Record<TurnChangesFile['status'], string> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R'
}

function statusWord(status: TurnChangesFile['status']): string {
  switch (status) {
    case 'added':
      return translate('components.chat.cards.statusAdded', 'Added')
    case 'modified':
      return translate('components.chat.cards.statusModified', 'Modified')
    case 'deleted':
      return translate('components.chat.cards.statusDeleted', 'Deleted')
    case 'renamed':
      return translate('components.chat.cards.statusRenamed', 'Renamed')
  }
}

type GoneReason = 'gone' | 'not-git' | 'failed'

function goneWords(reason: GoneReason): string {
  switch (reason) {
    case 'gone':
      return translate('components.chat.cards.diffGone', 'This diff is no longer available.')
    case 'not-git':
      return translate(
        'components.chat.cards.diffNotGit',
        'This workspace has no git history to diff.'
      )
    case 'failed':
      return translate('components.chat.cards.diffFailed', 'Could not load this diff.')
  }
}

type Loaded =
  | { state: 'loading' }
  | { state: 'ready'; patch: string; truncated: boolean }
  | { state: 'unavailable'; reason: GoneReason }

/** One changed file; where the host serves patches it opens to the diff, which takes comments. */
export function TurnChangesFileRow({
  file,
  turnId,
  expandable,
  commentKey,
  reverted = false,
  undone = false,
  detail,
  action,
  cited = null,
  restoresDraft = true,
  onPatchRead
}: {
  file: TurnChangesFile
  turnId: string
  expandable: boolean
  commentKey: string
  reverted?: boolean
  undone?: boolean
  /** One more line under the file. */
  detail?: string
  /** A control at the end of the row, beside what opens it. */
  action?: React.ReactNode
  /** Lines of this file to open the diff at. */
  cited?: CitedPassages | null
  /** Opens at a comment left half-written. Only one of a file's rows should. */
  restoresDraft?: boolean
  /** Told each patch the row reads. */
  onPatchRead?: (path: string, patch: string, truncated: boolean) => void
}): React.JSX.Element {
  const { sessionId, target } = useChatTurnEnv()
  const comments = useTurnComments(commentKey)
  const [open, setOpen] = useState(
    () => restoresDraft && readTurnDrafts(commentKey).some((draft) => draft.path === file.path)
  )
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const load = useCallback(() => {
    setLoaded({ state: 'loading' })
    void readStructuredAgentSessionTurnDiff(target, sessionId, turnId, file.path).then(
      (result: AgentSessionTurnDiffResult) => {
        setLoaded(
          result.ok
            ? { state: 'ready', patch: result.patch, truncated: result.truncated }
            : { state: 'unavailable', reason: result.reason }
        )
        if (result.ok) {
          onPatchRead?.(file.path, result.patch, result.truncated)
        }
      }
    )
  }, [file.path, onPatchRead, sessionId, target, turnId])
  useEffect(() => {
    if (open && loaded === null) {
      load()
    }
  }, [load, loaded, open])
  useEffect(() => {
    if (cited) {
      setOpen(true)
    }
  }, [cited])
  const unreadable = loaded?.state === 'unavailable'
  useEffect(() => {
    if (cited && unreadable) {
      cited.onMissing()
    }
  }, [cited, unreadable])
  const shown = expandable && open
  const count = comments.filter((comment) => comment.path === file.path).length
  const label = (
    <>
      <span
        className="w-4 shrink-0 text-center font-mono text-xs text-muted-foreground"
        title={statusWord(file.status)}
        aria-label={statusWord(file.status)}
      >
        {STATUS_LETTERS[file.status]}
      </span>
      <span className="min-w-0 flex-1 truncate font-mono text-chat-code" title={file.path}>
        {file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
      </span>
      {count > 0 && (
        <span className="shrink-0 text-xs text-muted-foreground">{commentCountLabel(count)}</span>
      )}
      {(undone || reverted) && (
        <span className="shrink-0 text-xs text-muted-foreground">
          {undone
            ? translate('components.chat.turnUndo.fileUndone', 'undone')
            : translate('components.chat.cards.fileReverted', 'reverted')}
        </span>
      )}
      <Delta
        {...(file.added !== undefined ? { added: file.added } : {})}
        {...(file.removed !== undefined ? { removed: file.removed } : {})}
      />
    </>
  )
  return (
    <li>
      <div className="flex min-w-0 items-center gap-1">
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((shown) => !shown)}
            className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-1 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              className={cn(
                'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
                open && 'rotate-90'
              )}
              aria-hidden="true"
            />
            {label}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2 px-1 py-1">
            <span className="size-3.5 shrink-0" aria-hidden="true" />
            {label}
          </div>
        )}
        {action}
      </div>
      {detail && <p className="px-6 pb-1 text-xs text-muted-foreground">{detail}</p>}
      {shown && loaded?.state === 'loading' && (
        <p className="px-6 py-2 text-xs text-muted-foreground">
          {translate('components.chat.cards.loadingDiff', 'Loading diff')}
        </p>
      )}
      {shown && loaded?.state === 'unavailable' && (
        <div className="flex items-center gap-2 px-6 py-2 text-xs text-muted-foreground">
          <span>{goneWords(loaded.reason)}</span>
          {loaded.reason === 'failed' && (
            <Button type="button" variant="outline" size="xs" onClick={load}>
              {translate('components.chat.cards.retry', 'Retry')}
            </Button>
          )}
        </div>
      )}
      {shown && loaded?.state === 'ready' && (
        <>
          <DiffPane
            patch={loaded.patch}
            path={file.path}
            commentKey={commentKey}
            comments={comments}
            cited={cited}
          />
          {loaded.truncated && (
            <p className="px-6 py-1 text-xs text-muted-foreground">
              {translate(
                'components.chat.cards.diffTruncated',
                "This diff is cut short at the host's size limit."
              )}
            </p>
          )}
        </>
      )}
    </li>
  )
}
