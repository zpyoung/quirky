import { useCallback, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import type { NeedsYouItem, NeedsYouSurface } from '../../../../shared/needs-you/needs-you-types'
import type { NeedsYouEntry } from '@/store/slices/needs-you/needs-you-view'
import { answerNeedsYouItem, NeedsYouAlreadyResolvedError } from './needs-you-client'

/** What a row says after your answer, kept on screen even once the host has dropped the item. */
export type RowOutcome = { kind: 'sent'; message: string } | { kind: 'late'; message: string }

function answeredOnSurface(surface: NeedsYouSurface | undefined, answer: string | null): string {
  switch (surface) {
    case 'phone':
      return answer === null
        ? translate('components.needsYou.late.phone', 'Answered on your phone.')
        : translate('components.needsYou.late.phoneWith', 'Answered on your phone: {{answer}}', {
            answer
          })
    case 'terminal':
      return answer === null
        ? translate('components.needsYou.late.terminal', 'Answered in the terminal.')
        : translate(
            'components.needsYou.late.terminalWith',
            'Answered in the terminal: {{answer}}',
            { answer }
          )
    case 'chat':
      return answer === null
        ? translate('components.needsYou.late.chat', 'Answered in the chat.')
        : translate('components.needsYou.late.chatWith', 'Answered in the chat: {{answer}}', {
            answer
          })
    case 'desktop':
    case undefined:
      return answer === null
        ? translate('components.needsYou.late.elsewhere', 'Answered in another window.')
        : translate(
            'components.needsYou.late.elsewhereWith',
            'Answered in another window: {{answer}}',
            { answer }
          )
  }
}

/** Who answered first, for a row whose answer arrived too late to be delivered. */
export function lateAnswerMessage(winner: NeedsYouItem | null): string {
  const resolution = winner?.resolution ?? null
  const answer = resolution?.answerLabel ?? null
  switch (resolution?.by) {
    case 'you':
      return answeredOnSurface(resolution.surface, answer)
    case 'avatar':
    case 'rule':
      return answer === null
        ? translate('components.needsYou.late.avatar', 'The avatar answered it.')
        : translate('components.needsYou.late.avatarWith', 'The avatar answered: {{answer}}', {
            answer
          })
    case 'source':
    case undefined:
      return translate('components.needsYou.late.gone', 'It already ended.')
  }
}

/** A plugin takes its answer on its own schedule, so an accepted one may still be waiting for it. */
function sentMessage(item: NeedsYouItem, answer: string): string {
  const plugin = item.origin?.workspaceLabel
  return item.answerDelivery === 'pending' && plugin
    ? translate(
        'components.needsYou.sentAwaitingPickup',
        'Sent “{{answer}}”. Waiting for {{plugin}} to pick it up.',
        // the label Recent and the phone quote, not this button's past tense
        { answer: item.resolution?.answerLabel ?? answer, plugin }
      )
    : translate('components.needsYou.sent', 'Sent “{{answer}}”.', { answer })
}

export type AnswerAction = {
  pending: boolean
  /** Why the last send failed; the item stays so you can try again. */
  error: string | null
  send: (answer: { optionId?: string; text?: string }, sentLabel: string) => void
}

/**
 * Sends your answer to the host that owns the item. A refusal because someone answered first
 * becomes a `late` outcome saying who; any other failure stays on the row with what happened.
 */
export function useNeedsYouAnswer(
  entry: NeedsYouEntry,
  onOutcome: (outcome: RowOutcome) => void
): AnswerAction {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { host, item } = entry
  const send = useCallback(
    (answer: { optionId?: string; text?: string }, sentLabel: string) => {
      setPending(true)
      setError(null)
      answerNeedsYouItem(host, item.id, answer)
        .then((answered) => onOutcome({ kind: 'sent', message: sentMessage(answered, sentLabel) }))
        .catch((caught: unknown) => {
          if (caught instanceof NeedsYouAlreadyResolvedError) {
            onOutcome({ kind: 'late', message: lateAnswerMessage(caught.item) })
            return
          }
          setError(
            readIpcErrorDetail(caught) ??
              translate('components.needsYou.sendFailed', "Couldn't send your answer.")
          )
        })
        .finally(() => setPending(false))
    },
    [host, item.id, onOutcome]
  )
  return { pending, error, send }
}
