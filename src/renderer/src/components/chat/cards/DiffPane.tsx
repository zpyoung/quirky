import { useMemo, useState } from 'react'
import { MessageSquarePlus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { parsePatchLines, type PatchLine } from './patch-lines'
import { isCitedLine, type CitedPassages } from './cited-patch-lines'
import {
  addTurnComment,
  closeTurnDraft,
  isDraftFor,
  keepTurnDraftText,
  openTurnDraft,
  removeTurnComment,
  useTurnDrafts,
  type TurnLineComment
} from './turn-comment-store'
import { useCitedLine } from './use-cited-line'
import { positionKeyed } from '../position-keyed'

type Numbered = Extract<PatchLine, { kind: 'context' | 'added' | 'removed' }>

/** The line a comment names: the new file's line, or the old file's for a removed line. */
const commentLine = (line: Numbered): number => line.newLine ?? line.oldLine ?? 0

const commentSide = (line: Numbered): TurnLineComment['side'] =>
  line.kind === 'removed' ? 'old' : 'new'

function CommentForm({
  initialText,
  focused,
  onType,
  onSave,
  onCancel
}: {
  initialText: string
  /** Only a form the person just opened takes focus, not one that comes back on screen. */
  focused: boolean
  onType: (text: string) => void
  onSave: (text: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const [text, setText] = useState(initialText)
  return (
    <div className="flex flex-col gap-2 border-y border-border bg-card px-3 py-2">
      <Textarea
        autoFocus={focused}
        rows={2}
        aria-label={translate('components.chat.cards.commentOnThisLine', 'Comment on this line')}
        placeholder={translate('components.chat.cards.commentForAgent', 'Comment for the agent')}
        value={text}
        onChange={(event) => {
          setText(event.target.value)
          onType(event.target.value)
        }}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
          {translate('components.chat.cards.cancel', 'Cancel')}
        </Button>
        <Button
          type="button"
          size="xs"
          disabled={text.trim() === ''}
          onClick={() => onSave(text.trim())}
        >
          {translate('components.chat.cards.addComment', 'Add comment')}
        </Button>
      </div>
    </div>
  )
}

/**
 * A patch drawn read-only. With `commentKey` the owner can hang a comment on any line; the
 * comments for `path` show under their lines and can be removed again.
 */
export function DiffPane({
  patch,
  path,
  commentKey,
  comments,
  cited = null
}: {
  patch: string
  path: string
  commentKey: string | null
  comments: readonly TurnLineComment[]
  /** Lines to bring on screen and mark. */
  cited?: CitedPassages | null
}): React.JSX.Element {
  const [opened, setOpened] = useState<number | null>(null)
  const lines = useMemo(() => parsePatchLines(patch), [patch])
  const numbered = useMemo(() => lines.filter((line) => line.kind !== 'hunk'), [lines])
  const { line: citedLine, ref: citedRow } = useCitedLine(cited, numbered)
  const drafts = useTurnDrafts(commentKey ?? '')
  const own = comments.filter((comment) => comment.path === path)
  return (
    <div
      role="table"
      aria-label={translate('components.chat.cards.changesTo', 'Changes to {{path}}', { path })}
      className="chat-diff max-h-96 overflow-auto border-t border-border font-mono text-chat-code scrollbar-sleek"
    >
      {positionKeyed(lines).map(({ key, item: line }, index) => {
        if (line.kind === 'hunk') {
          return (
            <div key={key} role="row" className="chat-diff-hunk px-3 py-0.5 text-muted-foreground">
              {line.text}
            </div>
          )
        }
        const number = commentLine(line)
        const side = commentSide(line)
        const attached = own.filter((comment) => comment.line === number && comment.side === side)
        const place = { path, line: number, side }
        const draft = drafts.find((one) => isDraftFor(one, place))
        return (
          <div key={key}>
            <div
              ref={line === citedLine ? citedRow : undefined}
              role="row"
              aria-current={line === citedLine ? 'true' : undefined}
              data-diff-line={line.kind}
              className={cn(
                'group/line flex min-w-0 items-start',
                line.kind === 'added' && 'chat-diff-added',
                line.kind === 'removed' && 'chat-diff-removed',
                isCitedLine(cited, line) && 'chat-diff-cited'
              )}
            >
              <span className="w-10 shrink-0 select-none pr-2 text-right text-muted-foreground">
                {number}
              </span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                {line.text}
              </span>
              {commentKey !== null && (
                <button
                  type="button"
                  aria-label={translate(
                    'components.chat.cards.commentOnLine',
                    'Comment on line {{number}}',
                    {
                      number
                    }
                  )}
                  onClick={() => {
                    setOpened(index)
                    openTurnDraft(commentKey, place)
                  }}
                  className="mr-2 shrink-0 rounded-md p-0.5 text-muted-foreground opacity-0 hover:bg-accent focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/line:opacity-100"
                >
                  <MessageSquarePlus className="size-3.5" />
                </button>
              )}
            </div>
            {attached.map((comment) => (
              <div
                key={comment.id}
                className="flex items-start gap-2 border-y border-border bg-card px-3 py-1.5 font-sans text-sm"
              >
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{comment.text}</span>
                {commentKey !== null && (
                  <button
                    type="button"
                    aria-label={translate('components.chat.cards.removeComment', 'Remove comment')}
                    onClick={() => removeTurnComment(commentKey, comment.id)}
                    className="shrink-0 rounded-md p-0.5 text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </div>
            ))}
            {draft && commentKey !== null && (
              <CommentForm
                initialText={draft.text}
                focused={opened === index}
                onType={(text) => keepTurnDraftText(commentKey, place, text)}
                onCancel={() => closeTurnDraft(commentKey, place)}
                onSave={(text) => {
                  addTurnComment(commentKey, { ...place, text })
                  closeTurnDraft(commentKey, place)
                }}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
