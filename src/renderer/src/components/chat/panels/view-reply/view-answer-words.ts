import { translate } from '@/i18n/i18n'
import type {
  ViewReplyDelivery,
  ViewReplyField
} from '../../../../../../shared/view-spec/view-interaction-types'
import { viewAnswerText } from '../../../../../../shared/view-spec/read-only-view-summary'
import type { ViewFieldQuestion } from '../../../../../../shared/view-spec/view-spec-types'
import type { ViewAnswerPhase } from '../../../../../../shared/view-spec/view-answer-phase'
import type { ViewReplyRefusal } from '../../../../../../shared/view-spec/view-reply-progress'

/** A long text answer is cut to this in the summary, which then says how long the answer is. */
const SUMMARY_TEXT_LENGTH = 160

export const confirmWords = (value: boolean): string =>
  value
    ? translate('components.chat.viewRender.confirmYes', 'Yes')
    : translate('components.chat.viewRender.confirmNo', 'No')

/** An answer as a person reads it, whole. */
export function answerWords(field: ViewReplyField): string {
  return typeof field.value === 'boolean' ? confirmWords(field.value) : viewAnswerText(field)
}

export function answerSummaryWords(field: ViewReplyField): string {
  const words = answerWords(field)
  return words.length <= SUMMARY_TEXT_LENGTH
    ? words
    : translate('components.chat.viewReply.longAnswer', '{{start}}… ({{count}} characters)', {
        start: words.slice(0, SUMMARY_TEXT_LENGTH),
        count: words.length
      })
}

function numberRule({ min, max, integer }: ViewFieldQuestion): string {
  if (min !== undefined && max !== undefined) {
    return integer
      ? translate(
          'components.chat.viewReply.wholeBetween',
          'Enter a whole number from {{min}} to {{max}}.',
          { min, max }
        )
      : translate(
          'components.chat.viewReply.numberBetween',
          'Enter a number from {{min}} to {{max}}.',
          { min, max }
        )
  }
  if (min !== undefined) {
    return integer
      ? translate('components.chat.viewReply.wholeFrom', 'Enter a whole number, {{min}} or more.', {
          min
        })
      : translate('components.chat.viewReply.numberFrom', 'Enter a number, {{min}} or more.', {
          min
        })
  }
  if (max !== undefined) {
    return integer
      ? translate('components.chat.viewReply.wholeUpTo', 'Enter a whole number, {{max}} or less.', {
          max
        })
      : translate('components.chat.viewReply.numberUpTo', 'Enter a number, {{max}} or less.', {
          max
        })
  }
  return integer
    ? translate('components.chat.viewReply.wholeNumber', 'Enter a whole number.')
    : translate('components.chat.viewReply.number', 'Enter a number.')
}

/** What the field needs, for one a submit cannot send. */
export function fieldProblemWords(question: ViewFieldQuestion): string {
  switch (question.type) {
    case 'select':
    case 'confirm':
      return translate('components.chat.viewReply.chooseOne', 'Choose an answer.')
    case 'multiselect':
      return translate('components.chat.viewReply.chooseSome', 'Choose at least one.')
    case 'number':
      return numberRule(question)
    case 'text':
      if (question.format === 'email') {
        return translate('components.chat.viewReply.email', 'Enter an email address.')
      }
      if (question.format === 'url') {
        return translate(
          'components.chat.viewReply.url',
          'Enter a full address, such as https://example.com.'
        )
      }
      return question.pattern === undefined
        ? translate('components.chat.viewReply.enterAnswer', 'Enter an answer.')
        : translate(
            'components.chat.viewReply.pattern',
            'Enter an answer in the form the question asks for.'
          )
  }
}

export function refusalWords(refusal: ViewReplyRefusal): string {
  switch (refusal.reason) {
    case 'stale-version':
      return translate(
        'components.chat.viewReply.refusedStale',
        "This card changed before your answer arrived, so it wasn't sent."
      )
    case 'closed':
      return translate(
        'components.chat.viewReply.refusedClosed',
        "The agent closed this card before your answer arrived, so it wasn't sent."
      )
    case 'superseded':
      return translate(
        'components.chat.viewReply.refusedSuperseded',
        "The chat has moved on from the agent that asked, so your answer wasn't sent. Reply in a message."
      )
    case 'not-found':
      return translate(
        'components.chat.viewReply.refusedNotFound',
        "This card is no longer in the chat, so your answer wasn't sent."
      )
    case 'unsupported':
    case 'not-interactive':
    case 'spec-unavailable':
      return translate(
        'components.chat.viewReply.refusedUnanswerable',
        "The host can't take an answer from this card, so yours wasn't sent. Reply in a message."
      )
    case 'invalid-values':
      return refusal.fieldIds.length > 0
        ? translate(
            'components.chat.viewReply.refusedValues',
            "The host didn't accept these answers. Check the marked fields."
          )
        : translate(
            'components.chat.viewReply.refusedTooLong',
            'These answers are too long to send. Shorten them, then submit again.'
          )
    default:
      return (
        refusal.message ??
        translate(
          'components.chat.viewReply.refused',
          "The host didn't accept your answer. Try again."
        )
      )
  }
}

/** One sentence on where answering stands; undefined while there is nothing to say. */
export function phaseWords(
  phase: ViewAnswerPhase,
  refusal: ViewReplyRefusal | null
): string | undefined {
  switch (phase.kind) {
    case 'inactive':
      switch (phase.reason) {
        case 'passive':
          return translate(
            'components.chat.viewReply.passive',
            "This card can't take an answer. Reply in a message."
          )
        case 'unsupported':
          return translate(
            'components.chat.viewReply.unsupported',
            "This chat's host isn't taking answers from cards: they're turned off there, or Quirky there needs an update. Reply in a message."
          )
        case 'closed':
          return translate(
            'components.chat.viewReply.closed',
            'The agent closed this card without an answer.'
          )
        case 'refused':
          return refusal ? refusalWords(refusal) : undefined
      }
      return undefined
    case 'waiting':
      switch (phase.reason) {
        case 'checking':
          return translate(
            'components.chat.viewReply.checking',
            'Checking whether this chat takes answers…'
          )
        case 'disconnected':
          return translate('components.chat.viewReply.disconnected', 'Connecting to this chat…')
        case 'outdated':
          return refusal ? refusalWords(refusal) : undefined
      }
      return undefined
    case 'open':
      return refusal ? refusalWords(refusal) : undefined
    case 'review':
      return refusal?.reason === 'stale-version'
        ? translate(
            'components.chat.viewReply.reviewUnsent',
            "This card changed before your answer arrived, so it wasn't sent. Check it before you answer again."
          )
        : translate(
            'components.chat.viewReply.review',
            'This card changed since you started. Check it before you answer.'
          )
    case 'sending':
      return translate('components.chat.viewReply.sending', 'Sending your answer…')
    case 'unconfirmed':
      return translate(
        'components.chat.viewReply.unconfirmed',
        "Quirky couldn't confirm that the chat got your answer. Trying again can't send it twice."
      )
    case 'answered':
      return translate('components.chat.viewReply.answered', 'Answered: {{answer}}', {
        answer: phase.reply.actionLabel
      })
  }
}

export function deliveryWords(delivery: ViewReplyDelivery): string {
  switch (delivery) {
    case 'queued':
      return translate(
        'components.chat.viewReply.deliveryQueued',
        'Queued until the agent can take it.'
      )
    case 'sending':
      return translate('components.chat.viewReply.deliverySending', 'On its way to the agent.')
    case 'sent':
      return translate('components.chat.viewReply.deliverySent', 'The agent has it.')
    case 'failed':
      return translate(
        'components.chat.viewReply.deliveryFailed',
        "It didn't reach the agent. Send it again from its message in this chat."
      )
    case 'canceled':
      return translate(
        'components.chat.viewReply.deliveryCanceled',
        "Its message was deleted, so the agent won't get it."
      )
    case 'unconfirmed':
      return translate(
        'components.chat.viewReply.deliveryUnconfirmed',
        "Quirky couldn't confirm that the agent got it."
      )
  }
}
