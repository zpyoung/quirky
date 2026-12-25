import { useId, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import {
  FRESH_START_NOTE_LIMIT,
  isLongFreshStartItem,
  type FreshStartItem
} from '../../../../../shared/fresh-start'
import type {
  FreshStartFlow,
  FreshStartStep,
  ShownFreshStart
} from '../../../../../shared/fresh-start-flow'
import {
  freshStartEndingLimitWords,
  freshStartItemLabel,
  freshStartLeftWords,
  freshStartStandingWords,
  freshStartStopWords,
  startFreshWords
} from './fresh-start-words'

function KeptItem({ item }: { item: FreshStartItem }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const textId = useId()
  const isLong = isLongFreshStartItem(item)
  const standing = freshStartStandingWords(item.standing)
  return (
    <li className="min-w-0" data-fresh-start-item={item.kind}>
      <div className="flex min-w-0 items-center gap-2 text-xs">
        <span>{freshStartItemLabel(item)}</span>
        {standing ? <Badge variant="outline">{standing}</Badge> : null}
      </div>
      <p
        id={textId}
        className={cn(
          'text-sm whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]',
          isLong && !expanded && 'line-clamp-3'
        )}
      >
        {item.text}
      </p>
      {isLong ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="-ml-2"
          aria-expanded={expanded}
          aria-controls={textId}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? translate('components.chat.freshStart.showLess', 'Show less')
            : translate('components.chat.freshStart.showMore', 'Show more')}
        </Button>
      ) : null}
    </li>
  )
}

function Preview({ preview }: { preview: ShownFreshStart }): React.JSX.Element {
  const { kept, left, endingLimits, corrections, isWorking } = preview
  return (
    <>
      <p>
        {translate(
          'components.chat.freshStart.description',
          'A new chat goes on with your request. Its agent gets what is listed here and nothing this chat’s agent wrote. Your files and this chat stay as they are.'
        )}
      </p>
      {isWorking ? (
        <p>
          {translate(
            'components.chat.freshStart.working',
            'Work is still going on in this chat. Starting fresh stops all of it.'
          )}
        </p>
      ) : null}
      <div className="flex max-h-[clamp(6rem,calc(100vh-29rem),18rem)] flex-col gap-3 overflow-y-auto text-left scrollbar-sleek">
        <h3 className="text-xs font-medium text-foreground">
          {translate('components.chat.freshStart.kept', 'Carried over')}
        </h3>
        <ul className="flex flex-col gap-2">
          {kept.map((item) => (
            <KeptItem key={item.id} item={item} />
          ))}
        </ul>
        {left.length > 0 ? (
          <>
            <h3 className="text-xs font-medium text-foreground">
              {translate('components.chat.freshStart.left', 'Left behind in this chat')}
            </h3>
            <ul className="flex flex-col gap-1 text-xs">
              {left.map((entry) => (
                <li key={entry.kind}>{freshStartLeftWords(entry)}</li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
      {endingLimits?.map((limit) => (
        <p key={limit} className="text-xs">
          {freshStartEndingLimitWords(limit)}
        </p>
      ))}
      {corrections ? (
        <p className="text-xs">
          {corrections.costUnknown
            ? translate(
                'components.chat.freshStart.costUnknown',
                'Quirky can’t tell what this request has cost, so the new chat gets no automatic correction.'
              )
            : translate(
                'components.chat.freshStart.corrections',
                'Automatic corrections left for this request: {{count}}. A new chat adds none.',
                { count: corrections.remaining }
              )}
        </p>
      ) : null}
    </>
  )
}

function titleOf(step: Exclude<FreshStartStep, { at: 'idle' | 'checking' }>): string {
  if (step.at === 'stopped') {
    return translate('components.chat.freshStart.stoppedTitle', 'No new chat yet')
  }
  return step.preview.startedAs
    ? translate('components.chat.freshStart.startedTitle', 'Already started fresh')
    : translate('components.chat.freshStart.title', 'Start this request fresh?')
}

/** Shows what the host says a new chat would be given and asks once, then says why when none was
 *  made. Closing it at any point but while the host works changes nothing. */
export function FreshStartDialog({
  step,
  flow,
  returnFocus
}: {
  step: FreshStartStep
  returnFocus: () => void
  flow: Pick<FreshStartFlow, 'confirm' | 'again' | 'close'>
}): React.JSX.Element | null {
  const [note, setNote] = useState('')
  const noteId = useId()
  if (step.at === 'idle' || step.at === 'checking') {
    return null
  }
  const isStarting = step.at === 'starting'
  const startedAs = step.at !== 'stopped' && step.preview.startedAs
  return (
    <Dialog open onOpenChange={(next) => !next && !isStarting && flow.close()}>
      <DialogContent
        scrollable
        showCloseButton={false}
        // The dialog has no trigger element to hand the focus back to.
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          returnFocus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{titleOf(step)}</DialogTitle>
          <DialogDescription asChild>
            <div className="flex flex-col gap-3 [overflow-wrap:anywhere]">
              {step.at === 'stopped' ? (
                <p>{freshStartStopWords(step.reason)}</p>
              ) : startedAs ? (
                <p>
                  {translate(
                    'components.chat.freshStart.started',
                    'This request goes on in another chat.'
                  )}
                </p>
              ) : (
                <Preview preview={step.preview} />
              )}
            </div>
          </DialogDescription>
        </DialogHeader>
        {step.at !== 'stopped' && !startedAs ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={noteId}>
              {translate('components.chat.freshStart.note', 'Note for the new agent (optional)')}
            </Label>
            <Textarea
              id={noteId}
              rows={2}
              value={note}
              maxLength={FRESH_START_NOTE_LIMIT}
              disabled={isStarting}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={isStarting} onClick={flow.close}>
            {step.at === 'stopped'
              ? translate('components.chat.freshStart.close', 'Close')
              : translate('components.chat.freshStart.cancel', 'Cancel')}
          </Button>
          {step.at === 'stopped' ? (
            <Button type="button" onClick={flow.again}>
              {translate('components.chat.freshStart.again', 'Check again')}
            </Button>
          ) : (
            <Button
              type="button"
              disabled={isStarting}
              aria-busy={isStarting}
              onClick={() => flow.confirm(note)}
            >
              {startedAs
                ? translate('components.chat.freshStart.openChat', 'Open that chat')
                : startFreshWords()}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
