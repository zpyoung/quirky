import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { SecuritySurface } from '@/components/ui/security-surface'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { cn } from '@/lib/utils'
import { PLUGIN_CHOICE_SOURCE_KIND } from '../../../../shared/avatar/avatar-hold-keys'
import type { InboxItemAnswerOption } from '../../../../shared/avatar/avatar-types'
import {
  acceptsTerminalReply,
  type NeedsYouItem
} from '../../../../shared/needs-you/needs-you-types'
import { approvalCommandNeedsReview } from '../../../../shared/needs-you/approval-command-review'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { NeedsYouAskCard } from './NeedsYouAskCard'
import { answerAskOnHost } from './needs-you-client'
import { inlineAskOptions, useNeedsYouAskModel } from './needs-you-ask-model'
import { goToNeedsYouSource } from './needs-you-navigation'
import { goToLabelFor, isFloorItem } from './needs-you-presentation'
import { useNeedsYouAnswer, type AnswerAction, type RowOutcome } from './needs-you-outcome'

/** Kinds whose source reads a typed note as an answer, beside or instead of its options. */
function acceptsNote(item: NeedsYouItem): boolean {
  switch (item.kind) {
    case 'workstream-decision':
    case 'workstream-escalation':
    case 'heimdall-escalation':
    case 'reopened':
      return true
    case 'ask':
      return (item.answerOptions?.length ?? 0) === 0
    case 'approval':
      return item.source.kind === PLUGIN_CHOICE_SOURCE_KIND && !item.answerOptions?.length
    case 'permission':
      return acceptsTerminalReply(item)
    case 'loop-needs-you':
    case 'loop-paused':
    case 'loop-cap':
    case 'heimdall-approval':
    case 'chat-prompt':
    case 'failed':
    case 'finished':
    case 'agent-finished':
    case 'ci-failing':
    case 'pr-ready':
    case 'pr-merged':
      return false
  }
}

/** Whether rejecting needs a reason the source reads back, as every floor item and a watcher approval do. */
export function rejectNeedsReason(item: NeedsYouItem): boolean {
  return item.floor !== null || item.kind === 'heimdall-approval'
}

function approveLabelOf(item: NeedsYouItem): string {
  return (
    item.answerOptions?.find((option) => option.id === 'approve')?.label ??
    translate('components.needsYou.approve', 'Approve')
  )
}

/** The source's own word for rejecting, with the ellipsis that says a reason box follows. */
function rejectLabelOf(item: NeedsYouItem): string {
  const label = item.answerOptions?.find((option) => option.id === 'reject')?.label
  return label === undefined
    ? translate('components.needsYou.rejectEllipsis', 'Reject…')
    : `${label}…`
}

const STRIP_OPTION_LIMIT = 3
const NO_OPTIONS: readonly InboxItemAnswerOption[] = []

function optionsOf(item: NeedsYouItem): readonly InboxItemAnswerOption[] {
  return item.answerOptions ?? NO_OPTIONS
}

/** The option the user is most likely to want first: the host's recommended one, else the first. */
function leadingOption(options: readonly InboxItemAnswerOption[]): InboxItemAnswerOption | null {
  return options.find((option) => option.recommended === true) ?? options[0] ?? null
}

function ErrorLine({ message }: { message: string | null }): React.JSX.Element | null {
  return message === null ? null : (
    <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
      {message}
    </p>
  )
}

function OptionButtons({
  options,
  action,
  limit,
  wrap = false
}: {
  options: readonly InboxItemAnswerOption[]
  action: AnswerAction
  limit: number
  wrap?: boolean
}): React.JSX.Element {
  const lead = leadingOption(options)
  return (
    <>
      {options.slice(0, limit).map((option) => (
        <Button
          key={option.id}
          type="button"
          size="xs"
          variant={option.id === lead?.id ? 'default' : 'secondary'}
          className={
            wrap
              ? 'h-auto min-h-6 max-w-full justify-start py-1 text-left whitespace-normal [overflow-wrap:anywhere]'
              : undefined
          }
          disabled={action.pending}
          onClick={() => action.send({ optionId: option.id }, option.label)}
        >
          {option.label}
        </Button>
      ))}
    </>
  )
}

/** The row's one-line controls, chosen by the item's answer shape. */
export function NeedsYouStripControls({
  entry,
  onOutcome,
  onExpand,
  onReview
}: {
  entry: NeedsYouEntry
  onOutcome: (outcome: RowOutcome) => void
  onExpand: () => void
  onReview: () => void
}): React.JSX.Element {
  const { item } = entry
  const action = useNeedsYouAnswer(entry, onOutcome)
  const askModel = useNeedsYouAskModel(entry)
  const [askError, setAskError] = useState<string | null>(null)
  const [askPending, setAskPending] = useState(false)

  if (isFloorItem(item)) {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="inline-flex h-4.5 items-center rounded-full border border-destructive/35 px-1.75 text-3xs font-semibold text-destructive">
          {item.floor === 'irreversible'
            ? translate('components.needsYou.floor.irreversible', 'Irreversible')
            : translate('components.needsYou.floor.scopeChange', 'Changes scope')}
        </span>
        <Button type="button" size="xs" variant="outline" onClick={onReview}>
          {translate('components.needsYou.floor.review', 'Review before deciding')}
        </Button>
      </div>
    )
  }

  if (entry.legacyAsk !== null) {
    const inline = inlineAskOptions(askModel)
    if (inline === null) {
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="xs" onClick={onExpand}>
            {translate('components.needsYou.answer', 'Answer…')}
          </Button>
        </div>
      )
    }
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {inline.slice(0, STRIP_OPTION_LIMIT).map((option, index) => (
            <Button
              key={option.id}
              type="button"
              size="xs"
              variant={index === 0 ? 'default' : 'secondary'}
              disabled={askPending}
              onClick={() => {
                setAskPending(true)
                setAskError(null)
                answerAskOnHost(entry.host, entry.legacyAsk?.askId ?? '', option.answers, [])
                  .then(() =>
                    onOutcome({
                      kind: 'sent',
                      message: translate('components.needsYou.sent', 'Sent “{{answer}}”.', {
                        answer: option.label
                      })
                    })
                  )
                  .catch((caught: unknown) =>
                    setAskError(
                      readIpcErrorDetail(caught) ??
                        translate('components.needsYou.sendFailed', "Couldn't send your answer.")
                    )
                  )
                  .finally(() => setAskPending(false))
              }}
            >
              {option.label}
            </Button>
          ))}
          <Button type="button" size="xs" variant="ghost" onClick={onExpand}>
            {translate('components.needsYou.details', 'Details')}
          </Button>
        </div>
        <ErrorLine message={askError} />
      </div>
    )
  }

  const options = optionsOf(item)
  switch (item.answerShape) {
    case 'options':
      return (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <OptionButtons
              options={options}
              action={action}
              wrap={item.kind === 'permission'}
              limit={options.length > STRIP_OPTION_LIMIT ? 2 : STRIP_OPTION_LIMIT}
            />
            {options.length > STRIP_OPTION_LIMIT ? (
              <Button type="button" size="xs" variant="ghost" onClick={onExpand}>
                {translate('components.needsYou.more', 'More…')}
              </Button>
            ) : acceptsNote(item) || askModel !== null ? (
              <Button type="button" size="xs" variant="ghost" onClick={onExpand}>
                {acceptsNote(item)
                  ? translate('components.needsYou.reply', 'Reply…')
                  : translate('components.needsYou.details', 'Details')}
              </Button>
            ) : null}
          </div>
          <ErrorLine message={action.error} />
        </div>
      )
    case 'allow-deny': {
      if (approvalCommandNeedsReview(item.command)) {
        return <ReviewFirst onExpand={onExpand} />
      }
      const lead = leadingOption(options)
      const deny = options.find((option) => option.id === 'deny') ?? options.at(-1) ?? null
      const shown = options.length > 2 ? [lead, deny] : [...options]
      return (
        <SecuritySurface>
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {shown.flatMap((option) =>
                option === null
                  ? []
                  : [
                      <Button
                        key={option.id}
                        type="button"
                        size="xs"
                        variant={option.id === lead?.id ? 'default' : 'secondary'}
                        disabled={action.pending}
                        onClick={() => action.send({ optionId: option.id }, option.label)}
                      >
                        {option.label}
                      </Button>
                    ]
              )}
              <Button type="button" size="xs" variant="ghost" onClick={onExpand}>
                {translate('components.needsYou.details', 'Details')}
              </Button>
            </div>
            <ErrorLine message={action.error} />
          </div>
        </SecuritySurface>
      )
    }
    case 'approve-reject':
      if (item.review) {
        return <ReviewFirst onExpand={onExpand} />
      }
      return (
        <SecuritySurface>
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                disabled={action.pending}
                onClick={() =>
                  action.send(
                    { optionId: 'approve' },
                    translate('components.needsYou.approved', 'Approved')
                  )
                }
              >
                {approveLabelOf(item)}
              </Button>
              <Button type="button" size="xs" variant="secondary" onClick={onExpand}>
                {rejectLabelOf(item)}
              </Button>
            </div>
            <ErrorLine message={action.error} />
          </div>
        </SecuritySurface>
      )
    case 'none':
      return acceptsTerminalReply(item) ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="xs" onClick={onExpand}>
            {translate('components.needsYou.reply', 'Reply…')}
          </Button>
          <GoToButton entry={entry} />
        </div>
      ) : (
        <GoToButton entry={entry} />
      )
  }
}

/** For decisions whose full text shows only once the row is expanded. */
function ReviewFirst({ onExpand }: { onExpand: () => void }): React.JSX.Element {
  return (
    <Button type="button" size="xs" variant="outline" onClick={onExpand}>
      {translate('components.needsYou.floor.review', 'Review before deciding')}
    </Button>
  )
}

/** Opens the item's source, for rows that can only be answered there. */
function GoToButton({ entry }: { entry: NeedsYouEntry }): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button type="button" size="xs" variant="outline" onClick={() => goToNeedsYouSource(entry)}>
        {goToLabelFor(entry.item)}
        <ExternalLink aria-hidden="true" />
      </Button>
    </div>
  )
}

function ChoiceList({
  options,
  selected,
  onSelect
}: {
  options: readonly InboxItemAnswerOption[]
  selected: string | null
  onSelect: (optionId: string) => void
}): React.JSX.Element {
  return (
    <div role="radiogroup" className="flex flex-col gap-1.5">
      {options.map((option) => {
        const checked = option.id === selected
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={() => onSelect(option.id)}
            className={cn(
              'flex min-w-0 items-start gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-left text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
              checked && 'border-primary ring-1 ring-primary'
            )}
          >
            <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">
              {option.label}
            </span>
            {option.recommended === true ? (
              <span className="shrink-0 text-3xs font-semibold tracking-wider text-primary uppercase">
                {translate('components.needsYou.recommended', 'Recommended')}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

function OptionsAndNote({
  entry,
  action,
  onCollapse
}: {
  entry: NeedsYouEntry
  action: AnswerAction
  onCollapse: () => void
}): React.JSX.Element {
  const { item } = entry
  const options = optionsOf(item)
  const [selected, setSelected] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const trimmed = note.trim()
  const noteAllowed = acceptsNote(item)
  const chosen = options.find((option) => option.id === selected) ?? null
  const canSend = (chosen !== null && options.length > 0) || (noteAllowed && trimmed !== '')
  const send = (): void => {
    if (action.pending || !canSend) {
      return
    }
    action.send(
      {
        ...(chosen === null ? {} : { optionId: chosen.id }),
        ...(trimmed === '' ? {} : { text: trimmed })
      },
      chosen?.label ?? trimmed
    )
  }
  return (
    <div className="flex flex-col gap-2">
      {options.length > 0 ? (
        <ChoiceList options={options} selected={selected} onSelect={setSelected} />
      ) : null}
      {noteAllowed ? (
        <Textarea
          value={note}
          disabled={action.pending}
          rows={2}
          aria-label={translate('components.needsYou.note', 'Add a note')}
          placeholder={translate('components.needsYou.notePlaceholder', 'Add a note')}
          onChange={(event) => setNote(event.target.value)}
        />
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="xs" disabled={action.pending || !canSend} onClick={send}>
          {translate('components.needsYou.sendAnswer', 'Send answer')}
        </Button>
        <Button type="button" size="xs" variant="ghost" onClick={onCollapse}>
          {translate('components.needsYou.collapse', 'Collapse')}
        </Button>
      </div>
      <ErrorLine message={action.error} />
    </div>
  )
}

function ApproveOrReject({
  entry,
  action,
  onCollapse
}: {
  entry: NeedsYouEntry
  action: AnswerAction
  onCollapse: () => void
}): React.JSX.Element {
  const { item } = entry
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const trimmed = reason.trim()
  const needsReason = rejectNeedsReason(item)
  return (
    <SecuritySurface>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            disabled={action.pending}
            onClick={() =>
              action.send(
                { optionId: 'approve' },
                translate('components.needsYou.approved', 'Approved')
              )
            }
          >
            {approveLabelOf(item)}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={action.pending}
            onClick={() => setRejecting(true)}
          >
            {rejectLabelOf(item)}
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={onCollapse}>
            {translate('components.needsYou.collapse', 'Collapse')}
          </Button>
        </div>
        {rejecting ? (
          <div className="flex flex-col gap-1.5">
            <Textarea
              value={reason}
              rows={2}
              disabled={action.pending}
              aria-label={translate('components.needsYou.rejectReason', 'Why not?')}
              placeholder={translate(
                'components.needsYou.rejectReasonPlaceholder',
                'Why not? The source reads this.'
              )}
              onChange={(event) => setReason(event.target.value)}
            />
            <Button
              type="button"
              size="xs"
              variant="secondary"
              className="self-start"
              disabled={action.pending || (needsReason && trimmed === '')}
              onClick={() =>
                action.send(
                  { optionId: 'reject', ...(trimmed === '' ? {} : { text: trimmed }) },
                  translate('components.needsYou.rejected', 'Rejected')
                )
              }
            >
              {translate('components.needsYou.sendRejection', 'Send rejection')}
            </Button>
          </div>
        ) : null}
        <ErrorLine message={action.error} />
      </div>
    </SecuritySurface>
  )
}

function AllowOrDeny({
  entry,
  action,
  onCollapse
}: {
  entry: NeedsYouEntry
  action: AnswerAction
  onCollapse: () => void
}): React.JSX.Element {
  const options = optionsOf(entry.item)
  const lead = leadingOption(options)
  return (
    <SecuritySurface>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {options.map((option) => (
            <Button
              key={option.id}
              type="button"
              size="xs"
              variant={option.id === lead?.id ? 'default' : 'secondary'}
              disabled={action.pending}
              onClick={() => action.send({ optionId: option.id }, option.label)}
            >
              {option.label}
            </Button>
          ))}
          <Button type="button" size="xs" variant="ghost" onClick={onCollapse}>
            {translate('components.needsYou.collapse', 'Collapse')}
          </Button>
        </div>
        <ErrorLine message={action.error} />
      </div>
    </SecuritySurface>
  )
}

/** The row's full controls when expanded: every option, a note box, or the ask's own card. */
export function NeedsYouExpandedControls({
  entry,
  onOutcome,
  onCollapse
}: {
  entry: NeedsYouEntry
  onOutcome: (outcome: RowOutcome) => void
  onCollapse: () => void
}): React.JSX.Element {
  const { item } = entry
  const action = useNeedsYouAnswer(entry, onOutcome)
  const askModel = useNeedsYouAskModel(entry)
  if (askModel !== null && (entry.legacyAsk !== null || item.answerShape === 'options')) {
    return (
      <div className="flex flex-col gap-1.5">
        <NeedsYouAskCard entry={entry} model={askModel} onOutcome={onOutcome} />
        <div>
          <Button type="button" size="xs" variant="ghost" onClick={onCollapse}>
            {translate('components.needsYou.collapse', 'Collapse')}
          </Button>
        </div>
      </div>
    )
  }
  switch (item.answerShape) {
    case 'options':
      return <OptionsAndNote entry={entry} action={action} onCollapse={onCollapse} />
    case 'approve-reject':
      return <ApproveOrReject entry={entry} action={action} onCollapse={onCollapse} />
    case 'allow-deny':
      return <AllowOrDeny entry={entry} action={action} onCollapse={onCollapse} />
    case 'none':
      return acceptsTerminalReply(item) ? (
        <OptionsAndNote entry={entry} action={action} onCollapse={onCollapse} />
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" size="xs" variant="ghost" onClick={onCollapse}>
            {translate('components.needsYou.collapse', 'Collapse')}
          </Button>
        </div>
      )
  }
}
