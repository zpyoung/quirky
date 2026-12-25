import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import {
  CHAT_CONTEXT_PIN_SECTIONS,
  CHAT_CONTEXT_SECTIONS,
  type ChatContextEntry,
  type ChatContextInspection,
  type ChatContextSource
} from '../../../../../shared/chat-context/chat-context'
import {
  authorWords,
  policyWords,
  reasonWords,
  scopeWords,
  sectionWords,
  sendsPins,
  tokenWords
} from './chat-context-words'
import type { ChatContextController } from './use-chat-context'

function SourceLink({ source }: { source: ChatContextSource }): React.JSX.Element {
  return source.url ? (
    <a
      href={source.url}
      target="_blank"
      rel="noreferrer"
      className="break-all underline underline-offset-2 hover:text-foreground"
    >
      {source.label}
    </a>
  ) : (
    <span className="break-all">{source.label}</span>
  )
}

function sentWords(sent: number | null): string {
  if (sent === null) {
    return translate('components.chat.context.sentUnknown', 'Not checked in a request yet')
  }
  if (sent === 0) {
    return translate('components.chat.context.sentNo', 'Wasn’t in the last request')
  }
  return sent === 1
    ? translate('components.chat.context.sentOnce', 'Was in the last request')
    : translate('components.chat.context.sentMany', 'Was in the last request {{times}} times', {
        times: sent
      })
}

function inclusionWords(included: boolean, sending: boolean): string {
  if (!included) {
    return translate('components.chat.context.leftOut', 'Left out')
  }
  return sending
    ? translate('components.chat.context.included', 'Included')
    : translate('components.chat.context.notSent', 'Not sent')
}

function EntryRow({
  entry,
  sending,
  changing,
  change
}: { entry: ChatContextEntry; sending: boolean } & Pick<
  ChatContextController,
  'changing' | 'change'
>): React.JSX.Element {
  const { id, revision, text, author, required } = entry
  const isPin =
    author !== 'resource' && CHAT_CONTEXT_PIN_SECTIONS.some((section) => section === entry.section)
  return (
    <li
      data-chat-context-entry={id}
      data-included={entry.included}
      className="space-y-1.5 rounded-md border border-border p-3"
    >
      <p className="max-h-40 overflow-y-auto text-sm break-words whitespace-pre-wrap scrollbar-sleek">
        {text}
      </p>
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
        <Badge variant={entry.included && sending ? 'secondary' : 'outline'}>
          {inclusionWords(entry.included, sending)}
        </Badge>
        <span>{reasonWords(entry.reason)}</span>
        <span aria-hidden="true">·</span>
        <span>{sentWords(entry.sent)}</span>
      </p>
      <p className="text-xs text-muted-foreground">
        {[
          authorWords(author),
          entry.policy ? policyWords(entry.policy) : scopeWords(entry.scope),
          entry.taskScope,
          translate('components.chat.context.revision', 'Revision {{revision}}', { revision }),
          tokenWords(entry.estimatedTokens)
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {entry.source ? (
        <p className="text-xs text-muted-foreground">
          {translate('components.chat.context.source', 'Source')}{' '}
          <SourceLink source={entry.source} />
        </p>
      ) : null}
      {isPin ? (
        <div className="flex gap-1">
          {author === 'agent' ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={changing}
              onClick={() => void change({ kind: 'revise', id, revision, text, required })}
            >
              {translate('components.chat.context.pinIt', 'Pin it')}
            </Button>
          ) : (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={changing}
              onClick={() =>
                void change({ kind: 'revise', id, revision, text, required: !required })
              }
            >
              {required
                ? translate('components.chat.context.makeOptional', 'Make optional')
                : translate('components.chat.context.makeRequired', 'Make required')}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={changing}
            onClick={() => void change({ kind: 'unpin', id, revision })}
          >
            {author === 'agent'
              ? translate('components.chat.context.dismiss', 'Dismiss')
              : translate('components.chat.context.unpin', 'Unpin')}
          </Button>
        </div>
      ) : null}
    </li>
  )
}

/** Every entry in the order the model gets them, with why each is in or out. */
export function ChatContextEntries({
  context,
  changing,
  change
}: { context: ChatContextInspection } & Pick<
  ChatContextController,
  'changing' | 'change'
>): React.JSX.Element {
  const files = context.lastRequest?.projectFiles ?? []
  const sections = CHAT_CONTEXT_SECTIONS.map((section) => ({
    section,
    entries: context.entries.filter((entry) => entry.section === section),
    files: section === 'project' ? files : []
  })).filter(({ entries, files: read }) => entries.length + read.length > 0)
  if (sections.length === 0) {
    return (
      <p className="text-xs text-muted-foreground">
        {translate(
          'components.chat.context.empty',
          'Nothing is pinned. Add a goal or a pin to keep it in front of the agent.'
        )}
      </p>
    )
  }
  return (
    <>
      {sections.map(({ section, entries, files: read }) => (
        <section key={section} aria-label={sectionWords(section)} className="space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">{sectionWords(section)}</h3>
          <ul className="space-y-2">
            {read.map(({ name, tokens, sent }) => (
              <li key={`file:${name}`} className="text-xs text-muted-foreground">
                <span className="font-mono text-foreground">{name}</span>
                {' · '}
                {sent
                  ? translate(
                      'components.chat.context.fileSent',
                      'Read by the agent itself, in the last request'
                    )
                  : translate('components.chat.context.fileNotSent', 'Wasn’t in the last request')}
                {' · '}
                {tokenWords(tokens)}
              </li>
            ))}
            {entries.map((entry) => (
              <EntryRow
                key={entry.id}
                entry={entry}
                sending={sendsPins(context.standing)}
                changing={changing}
                change={change}
              />
            ))}
          </ul>
        </section>
      ))}
    </>
  )
}
