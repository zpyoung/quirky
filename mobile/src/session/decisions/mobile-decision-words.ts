import { viewAnswerText } from '../../../../src/shared/view-spec/read-only-view-summary'
import type { ViewAnswering } from '../../../../src/shared/view-spec/view-answering'
import type { ViewAnswerPhase } from '../../../../src/shared/view-spec/view-answer-phase'
import type {
  ViewReplyDelivery,
  ViewReplyField
} from '../../../../src/shared/view-spec/view-interaction-types'
import type { ViewReplyRefusal } from '../../../../src/shared/view-spec/view-reply-progress'
import type { ViewFieldQuestion } from '../../../../src/shared/view-spec/view-spec-types'
import type { Translate } from '../../i18n/mobile-i18n'

/** A long text answer is cut to this in the summary, which then says how long the answer is. */
const SUMMARY_TEXT_LENGTH = 160

export const confirmWords = (value: boolean, t: Translate): string =>
  value ? t('session.decision.confirmYes', 'Yes') : t('session.decision.confirmNo', 'No')

/** An answer as a person reads it, whole. */
export function answerWords(field: ViewReplyField, t: Translate): string {
  return typeof field.value === 'boolean' ? confirmWords(field.value, t) : viewAnswerText(field)
}

export function answerSummaryWords(field: ViewReplyField, t: Translate): string {
  const words = answerWords(field, t)
  return words.length <= SUMMARY_TEXT_LENGTH
    ? words
    : t('session.decision.longAnswer', '{{start}}… ({{count}} characters)', {
        start: words.slice(0, SUMMARY_TEXT_LENGTH),
        count: words.length
      })
}

function numberRule({ min, max, integer }: ViewFieldQuestion, t: Translate): string {
  if (min !== undefined && max !== undefined) {
    return integer
      ? t('session.decision.wholeBetween', 'Enter a whole number from {{min}} to {{max}}.', {
          min,
          max
        })
      : t('session.decision.numberBetween', 'Enter a number from {{min}} to {{max}}.', { min, max })
  }
  if (min !== undefined) {
    return integer
      ? t('session.decision.wholeFrom', 'Enter a whole number, {{min}} or more.', {
          min
        })
      : t('session.decision.numberFrom', 'Enter a number, {{min}} or more.', {
          min
        })
  }
  if (max !== undefined) {
    return integer
      ? t('session.decision.wholeUpTo', 'Enter a whole number, {{max}} or less.', {
          max
        })
      : t('session.decision.numberUpTo', 'Enter a number, {{max}} or less.', {
          max
        })
  }
  return integer
    ? t('session.decision.wholeNumber', 'Enter a whole number.')
    : t('session.decision.number', 'Enter a number.')
}

/** What the field needs, for one a submit cannot send. */
export function fieldProblemWords(question: ViewFieldQuestion, t: Translate): string {
  switch (question.type) {
    case 'select':
    case 'confirm':
      return t('session.decision.chooseOne', 'Choose an answer.')
    case 'multiselect':
      return t('session.decision.chooseSome', 'Choose at least one.')
    case 'number':
      return numberRule(question, t)
    case 'text':
      if (question.format === 'email') {
        return t('session.decision.email', 'Enter an email address.')
      }
      if (question.format === 'url') {
        return t('session.decision.url', 'Enter a full address, such as https://example.com.')
      }
      return question.pattern === undefined
        ? t('session.decision.enterAnswer', 'Enter an answer.')
        : t('session.decision.pattern', 'Enter an answer in the form the question asks for.')
  }
}

function refusalWords(refusal: ViewReplyRefusal, t: Translate): string {
  switch (refusal.reason) {
    case 'stale-version':
      return t(
        'session.decision.refusedStale',
        "This card changed before your answer arrived, so it wasn't sent."
      )
    case 'closed':
      return t(
        'session.decision.refusedClosed',
        "The agent closed this card before your answer arrived, so it wasn't sent."
      )
    case 'superseded':
      return t(
        'session.decision.refusedSuperseded',
        "The chat has moved on from the agent that asked, so your answer wasn't sent. Reply in a message."
      )
    case 'not-found':
      return t(
        'session.decision.refusedNotFound',
        "This card is no longer in the chat, so your answer wasn't sent."
      )
    case 'unsupported':
    case 'not-interactive':
    case 'spec-unavailable':
      return t(
        'session.decision.refusedUnanswerable',
        "The host can't take an answer from this card, so yours wasn't sent. Reply in a message."
      )
    case 'invalid-values':
      return refusal.fieldIds.length > 0
        ? t(
            'session.decision.refusedValues',
            "The host didn't accept these answers. Check the marked fields."
          )
        : t(
            'session.decision.refusedTooLong',
            'These answers are too long to send. Shorten them, then submit again.'
          )
    default:
      return (
        refusal.message ??
        t('session.decision.refused', "The host didn't accept your answer. Try again.")
      )
  }
}

/** One sentence on where answering stands; undefined while there is nothing to say. */
function phaseWords(
  phase: ViewAnswerPhase,
  refusal: ViewReplyRefusal | null,
  t: Translate
): string | undefined {
  switch (phase.kind) {
    case 'inactive':
      switch (phase.reason) {
        case 'passive':
          return t(
            'session.decision.passive',
            "This card can't take an answer. Reply in a message."
          )
        case 'unsupported':
          return t(
            'session.decision.unsupported',
            "This chat's host isn't taking answers from cards: they're turned off there, or Quirky on it or on your computer needs an update. Reply in a message."
          )
        case 'closed':
          return t('session.decision.closed', 'The agent closed this card without an answer.')
        case 'refused':
          return refusal ? refusalWords(refusal, t) : undefined
      }
      return undefined
    case 'waiting':
      switch (phase.reason) {
        case 'checking':
          return t('session.decision.checking', 'Checking whether this chat takes answers…')
        case 'disconnected':
          return t(
            'session.decision.disconnected',
            "Not connected to this chat. You can answer once it's back."
          )
        case 'outdated':
          return refusal ? refusalWords(refusal, t) : undefined
      }
      return undefined
    case 'open':
      return refusal ? refusalWords(refusal, t) : undefined
    case 'review':
      return refusal?.reason === 'stale-version'
        ? t(
            'session.decision.reviewUnsent',
            "This card changed before your answer arrived, so it wasn't sent. Check it before you answer again."
          )
        : t(
            'session.decision.review',
            'This card changed since you started. Check it before you answer.'
          )
    case 'sending':
      return t('session.decision.sending', 'Sending your answer…')
    case 'unconfirmed':
      return t(
        'session.decision.unconfirmed',
        "Quirky couldn't confirm that the chat got your answer. Trying again can't send it twice."
      )
    case 'answered':
      return t('session.decision.answered', 'Answered: {{answer}}', {
        answer: phase.reply.actionLabel
      })
  }
}

function deliveryWords(delivery: ViewReplyDelivery, t: Translate): string {
  switch (delivery) {
    case 'queued':
      return t('session.decision.deliveryQueued', 'Queued until the agent can take it.')
    case 'sending':
      return t('session.decision.deliverySending', 'On its way to the agent.')
    case 'sent':
      return t('session.decision.deliverySent', 'The agent has it.')
    case 'failed':
      return t(
        'session.decision.deliveryFailed',
        "It didn't reach the agent. Send it again from its message in this chat."
      )
    case 'canceled':
      return t(
        'session.decision.deliveryCanceled',
        "Its message was deleted, so the agent won't get it."
      )
    case 'unconfirmed':
      return t(
        'session.decision.deliveryUnconfirmed',
        "Quirky couldn't confirm that the agent got it."
      )
  }
}

/** Where answering stands, sentence by sentence; empty while there is nothing to say. */
export function decisionStatusWords(answering: ViewAnswering, t: Translate): string[] {
  const { phase, refusal, tooLong, mode, problemIds } = answering
  if (phase.kind === 'answered') {
    return [
      // a form's answers show in its fields
      mode === 'form'
        ? t('session.decision.answeredForm', 'Answered')
        : phaseWords(phase, refusal, t),
      phase.delivery && deliveryWords(phase.delivery, t),
      phase.notSent
        ? t(
            'session.decision.notSent',
            "This answer was accepted first, so what you had here wasn't sent."
          )
        : undefined
    ].filter((words): words is string => typeof words === 'string')
  }
  if (phase.kind === 'open' && tooLong) {
    return [
      t(
        'session.decision.refusedTooLong',
        'These answers are too long to send. Shorten them, then submit again.'
      )
    ]
  }
  const words = phaseWords(phase, refusal, t)
  if (words !== undefined) {
    return [words]
  }
  return problemIds.size > 0
    ? [t('session.decision.checkMarked', 'Nothing was sent. Check the marked answers.')]
    : []
}
