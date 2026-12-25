import type { Ref } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import type { ViewAnswering } from '../../../../../../shared/view-spec/view-answering'
import { deliveryWords, phaseWords } from '../view-reply/view-answer-words'

const NOTE_PHASES: ReadonlySet<string> = new Set(['review', 'unconfirmed'])

function statusWords({ phase, refusal, tooLong, mode }: ViewAnswering): string[] {
  if (phase.kind === 'answered') {
    return [
      // a form's answers show in its fields
      mode === 'form'
        ? translate('components.chat.viewReply.answeredForm', 'Answered')
        : phaseWords(phase, refusal),
      phase.delivery && deliveryWords(phase.delivery),
      phase.notSent &&
        translate(
          'components.chat.viewReply.notSent',
          "This answer was accepted first, so what you had here wasn't sent."
        )
    ].filter((words): words is string => typeof words === 'string')
  }
  if (phase.kind === 'open' && tooLong) {
    return [
      translate(
        'components.chat.viewReply.refusedTooLong',
        'These answers are too long to send. Shorten them, then submit again.'
      )
    ]
  }
  const words = phaseWords(phase, refusal)
  return words === undefined ? [] : [words]
}

/** Where answering the card stands, and the way on from there. Takes the focus of a control that
 *  goes away, so a keyboard keeps its place. */
export function ViewAnswerStatus({
  answering,
  ref
}: {
  answering: ViewAnswering
  ref: Ref<HTMLDivElement>
}) {
  const { phase, refusal, review, askAgain } = answering
  const words = statusWords(answering)
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="group"
      aria-label={translate('components.chat.viewReply.status', 'Answer status')}
      data-view-answer={phase.kind}
      data-refusal={refusal?.reason}
      data-attention={NOTE_PHASES.has(phase.kind) || refusal !== null || undefined}
      className="native-chat-view-answer"
    >
      <div role="status" className="flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]">
        {words.map((line) => (
          <p key={line} className="m-0">
            {line}
          </p>
        ))}
      </div>
      {phase.kind === 'review' && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="xs" onClick={() => review(true)}>
            {phase.edited
              ? translate('components.chat.viewReply.keepAnswers', 'Continue with my answers')
              : translate('components.chat.viewReply.continue', 'Continue')}
          </Button>
          {phase.edited && (
            <Button type="button" size="xs" variant="outline" onClick={() => review(false)}>
              {translate('components.chat.viewReply.startOver', 'Start over')}
            </Button>
          )}
        </div>
      )}
      {phase.kind === 'unconfirmed' && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="self-start"
          disabled={askAgain === null}
          onClick={() => askAgain?.()}
        >
          {translate('components.chat.viewReply.tryAgain', 'Try again')}
        </Button>
      )}
    </div>
  )
}
