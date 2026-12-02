import { useState } from 'react'
import { MessageSquare } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type { Thread } from '../../../../../shared/agent-session-brainstorm/brainstorm-journal-items'
import { useRequiredBrainstormEnv } from './brainstorm-env'
import { threadFor } from './brainstorm-projection'

function resolutionWords(resolution: NonNullable<Thread['resolution']>): string {
  return resolution === 'addressed'
    ? translate('components.chat.brainstorm.threadAddressed', 'Addressed')
    : translate('components.chat.brainstorm.threadNotAddressed', 'Not addressed')
}

/** The messages of one thread and the box that adds to it. */
export function BrainstormThreadBody({
  blockId,
  thread
}: {
  blockId: string
  thread: Thread | undefined
}): React.JSX.Element {
  const { actions } = useRequiredBrainstormEnv()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const messages = thread?.messages ?? []
  const waiting = messages.at(-1)?.from === 'owner' && thread?.resolution === undefined
  const send = (): void => {
    const trimmed = text.trim()
    if (trimmed === '' || sending) {
      return
    }
    setSending(true)
    void actions
      .comment(blockId, trimmed, thread?.id)
      .then((ok) => {
        if (ok) {
          setText('')
        }
      })
      .finally(() => setSending(false))
  }
  return (
    <div
      data-brainstorm-thread-body={blockId}
      className="flex flex-col gap-2 border-l-2 border-primary pl-3 text-xs"
    >
      {messages.map((message) => (
        <p
          key={`${message.at}:${message.from}:${message.text}`}
          className="[overflow-wrap:anywhere]"
        >
          <span className="font-semibold text-foreground">
            {message.from === 'agent'
              ? translate('components.chat.brainstorm.threadAgent', 'Agent')
              : translate('components.chat.brainstorm.threadYou', 'You')}
          </span>{' '}
          <span className="text-muted-foreground">{message.text}</span>
        </p>
      ))}
      {thread?.resolution ? (
        <Badge variant="outline">{resolutionWords(thread.resolution)}</Badge>
      ) : null}
      {waiting ? (
        <p className="text-muted-foreground">
          {translate('components.chat.brainstorm.threadWaiting', 'The agent will reply here.')}
        </p>
      ) : null}
      <Textarea
        rows={2}
        value={text}
        disabled={sending}
        placeholder={translate('components.chat.brainstorm.threadPlaceholder', 'Add a comment')}
        aria-label={translate('components.chat.brainstorm.threadPlaceholder', 'Add a comment')}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex justify-end">
        <Button
          type="button"
          size="xs"
          variant="secondary"
          disabled={sending || text.trim() === ''}
          onClick={send}
        >
          {translate('components.chat.brainstorm.threadSend', 'Comment')}
        </Button>
      </div>
    </div>
  )
}

/** A comment thread pinned to one block: a toggle with the comment count, then the thread. */
export function BrainstormThread({ blockId }: { blockId: string }): React.JSX.Element {
  const { state } = useRequiredBrainstormEnv()
  const thread = threadFor(state, blockId)
  const count = thread?.messages.length ?? 0
  const [open, setOpen] = useState(count > 0)
  return (
    <div className="flex flex-col gap-2" data-brainstorm-thread={blockId}>
      <div>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <MessageSquare aria-hidden="true" />
          {count === 0
            ? translate('components.chat.brainstorm.threadOpen', 'Comment')
            : count === 1
              ? translate('components.chat.brainstorm.threadCount_one', '{{count}} comment', {
                  count
                })
              : translate('components.chat.brainstorm.threadCount_other', '{{count}} comments', {
                  count
                })}
        </Button>
      </div>
      {open ? <BrainstormThreadBody blockId={blockId} thread={thread} /> : null}
    </div>
  )
}
