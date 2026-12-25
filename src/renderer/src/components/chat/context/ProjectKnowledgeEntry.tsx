import { useId, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import {
  eventWords,
  provenanceWords
} from '../../../../../shared/project-knowledge/knowledge-provenance-words'
import {
  confidenceWords,
  holdWords,
  kindWords,
  usageWords
} from '../../../../../shared/project-knowledge/knowledge-words'
import type {
  KnowledgeEntryView,
  KnowledgeEvent
} from '../../../../../shared/project-knowledge/project-knowledge'
import { ProjectKnowledgeForm } from './ProjectKnowledgeForm'
import type { ProjectKnowledgeController } from './use-project-knowledge'

function EntryHistory({
  read
}: {
  read: () => Promise<readonly KnowledgeEvent[]>
}): React.JSX.Element {
  const [events, setEvents] = useState<readonly KnowledgeEvent[] | 'failed' | null>(null)
  return (
    <details
      className="text-xs text-muted-foreground"
      onToggle={(event) => {
        if (event.currentTarget.open) {
          void read().then(setEvents, () => setEvents('failed'))
        }
      }}
    >
      <summary className="cursor-pointer">
        {translate('components.chat.knowledge.history', 'History')}
      </summary>
      {events === 'failed' ? (
        <p role="alert" className="pt-1 text-destructive">
          {translate('components.chat.knowledge.historyFailed', 'Its history can’t be read now.')}
        </p>
      ) : (
        <ol className="space-y-1 pt-1">
          {events?.map((event) => (
            <li key={`${event.revision}:${event.what}:${event.at}`} className="break-words">
              {new Date(event.at).toLocaleString()} · {eventWords(translate, event)}
            </li>
          ))}
        </ol>
      )}
    </details>
  )
}

/** One entry with where it came from, whether the agent gets it, and what a person can do with it. */
export function ProjectKnowledgeEntry({
  entry,
  entries,
  changing,
  change,
  readHistory
}: {
  entry: KnowledgeEntryView
  /** All of the project's, to show what this one replaces. */
  entries: readonly KnowledgeEntryView[]
  readHistory: (id: string) => Promise<readonly KnowledgeEvent[]>
} & Pick<ProjectKnowledgeController, 'changing' | 'change'>): React.JSX.Element {
  const { id, revision, status, use, holds } = entry
  const row = useRef<HTMLLIElement>(null)
  const deleteNote = useId()
  const [open, setOpen] = useState<'correct' | 'delete' | null>(null)
  /** What was open last, whose button gets the focus back. */
  const [closed, setClosed] = useState<typeof open>(null)
  const close = (): void => {
    setClosed(open)
    setOpen(null)
  }
  const remove = async (): Promise<void> => {
    const here = row.current
    // After the last entry comes the button that adds one.
    const next =
      here?.nextElementSibling ??
      here?.previousElementSibling ??
      here?.closest('ul')?.nextElementSibling
    here?.focus({ preventScroll: true })
    const isGone = await change({ kind: 'delete', id })
    if (isGone && document.activeElement === here && next instanceof HTMLElement) {
      next.focus()
    }
  }
  const act = (
    kind: 'approve' | 'reject' | 'confirm',
    words: string,
    variant: 'outline' | 'ghost'
  ): React.JSX.Element => (
    <Button
      type="button"
      variant={variant}
      size="xs"
      disabled={changing}
      onClick={() => {
        // The buttons change with the answer, so the entry keeps the focus.
        row.current?.focus({ preventScroll: true })
        void change({ kind, id, revision })
      }}
    >
      {words}
    </Button>
  )
  return (
    <li
      ref={row}
      tabIndex={-1}
      data-knowledge-entry={id}
      data-use={use}
      className="space-y-1.5 rounded-md border border-border p-3 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <p className="max-h-40 overflow-y-auto text-sm break-words whitespace-pre-wrap scrollbar-sleek">
        {entry.text}
      </p>
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
        <Badge variant={use === 'sent-next' ? 'secondary' : 'outline'}>
          {usageWords(translate, use)}
        </Badge>
        <span>{kindWords(translate, entry.kind)}</span>
        <span aria-hidden="true">·</span>
        <span>{confidenceWords(translate, entry.confidence)}</span>
        <span aria-hidden="true">·</span>
        <span>
          {translate('components.chat.context.revision', 'Revision {{revision}}', { revision })}
        </span>
        {entry.sent ? (
          <>
            <span aria-hidden="true">·</span>
            <span>{translate('components.chat.context.sentOnce', 'Was in the last request')}</span>
          </>
        ) : null}
      </p>
      {holds.length > 0 ? (
        <ul className="space-y-1 rounded-md bg-status-warning-background p-2 text-xs break-words text-status-warning-foreground">
          {holds.map((hold) => (
            <li key={JSON.stringify(hold)}>{holdWords(translate, hold)}</li>
          ))}
        </ul>
      ) : null}
      <ul className="text-xs break-words text-muted-foreground">
        {provenanceWords(translate, entry, entries).map((line) => (
          <li key={line}>{line}</li>
        ))}
        {entry.resource?.provenance.url ? (
          <li>
            <a
              href={entry.resource.provenance.url}
              target="_blank"
              rel="noreferrer"
              className="break-all underline underline-offset-2 hover:text-foreground"
            >
              {entry.resource.provenance.label}
            </a>
          </li>
        ) : null}
      </ul>
      <EntryHistory key={revision} read={() => readHistory(id)} />
      {open === 'correct' ? (
        <ProjectKnowledgeForm
          entry={entry}
          changing={changing}
          cancel={close}
          save={(words) => change({ kind: 'correct', id, revision, entry: words })}
        />
      ) : open === 'delete' ? (
        <div className="space-y-1.5 text-xs">
          <p id={deleteNote}>
            {translate(
              'components.chat.knowledge.deleteNote',
              'Its words and history are removed from this chat’s computer. Messages in chats stay as they are.'
            )}
          </p>
          <div className="flex gap-1">
            <Button
              type="button"
              variant="destructive"
              size="xs"
              disabled={changing}
              onClick={() => void remove()}
            >
              {translate('components.chat.knowledge.deleteForGood', 'Delete for good')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              autoFocus
              aria-describedby={deleteNote}
              onClick={close}
            >
              {translate('components.chat.knowledge.cancel', 'Cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1">
          {holds.length > 0 && status === 'active'
            ? act(
                'confirm',
                translate('components.chat.knowledge.confirm', 'Still true'),
                'outline'
              )
            : null}
          {status === 'active'
            ? null
            : act('approve', translate('components.chat.knowledge.approve', 'Approve'), 'outline')}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            autoFocus={closed === 'correct'}
            disabled={changing}
            onClick={() => setOpen('correct')}
          >
            {translate('components.chat.knowledge.correct', 'Correct')}
          </Button>
          {status === 'rejected'
            ? null
            : act('reject', translate('components.chat.knowledge.reject', 'Reject'), 'ghost')}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            autoFocus={closed === 'delete'}
            disabled={changing}
            onClick={() => setOpen('delete')}
          >
            {translate('components.chat.knowledge.delete', 'Delete')}
          </Button>
        </div>
      )}
    </li>
  )
}
