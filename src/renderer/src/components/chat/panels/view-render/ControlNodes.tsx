import { Check, LoaderCircle } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/utils'
import type { ViewAnswering } from '../../../../../../shared/view-spec/view-answering'
import { asFieldQuestion } from '../../../../../../shared/view-spec/view-reply-validation'
import type { ViewFieldQuestion } from '../../../../../../shared/view-spec/view-spec-types'
import { inertControlProps } from '../view-reply/use-view-answering'
import { answerSummaryWords, answerWords } from '../view-reply/view-answer-words'
import { FieldControl } from './FieldControl'
import { asString, type NodeProps } from '../../../../../../shared/view-spec/view-prop-readers'
import { useAnswering } from './view-runtime'

/** What the submit button below it will send, answer by answer. */
function OutgoingSummary({ answering }: { answering: ViewAnswering }) {
  return (
    <section
      data-view-outgoing
      aria-label={translate('components.chat.viewReply.outgoing', 'Your answer')}
      className="flex min-w-0 flex-col gap-1 text-xs"
    >
      <h4 className="font-medium">
        {translate('components.chat.viewReply.outgoing', 'Your answer')}
      </h4>
      <dl className="flex min-w-0 flex-col gap-1">
        {answering.outgoing.map(({ id, question, field }) => (
          <div key={id} className="flex min-w-0 flex-wrap gap-x-1.5 [overflow-wrap:anywhere]">
            <dt className="text-muted-foreground">{question}</dt>
            <dd className="min-w-0 whitespace-pre-wrap">
              {field
                ? answerSummaryWords(field)
                : translate('components.chat.viewReply.noAnswer', 'No answer')}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/** One choice of a decision that is over: the chosen one is marked, and none is a control. */
function SettledChoice({ label, chosen }: { label: string; chosen: boolean }) {
  return (
    <Badge
      data-view-node="button"
      data-chosen={chosen || undefined}
      variant={chosen ? 'secondary' : 'outline'}
      className={cn(
        'h-auto max-w-full self-start whitespace-normal [overflow-wrap:anywhere]',
        !chosen && 'text-muted-foreground'
      )}
    >
      {chosen && (
        <Check role="img" aria-label={translate('components.chat.viewReply.chosen', 'Chosen')} />
      )}
      <span>{label}</span>
    </Badge>
  )
}

export function ButtonNode({ props }: { props: NodeProps }) {
  const answering = useAnswering()
  const { phase, mode, controls, submittingActionId } = answering
  const label = asString(props.label)
  const action = asString(props.action)
  if (phase.kind === 'answered') {
    // a form's answers stay in its fields, so its submit button has nothing left to say
    return mode === 'form' ? null : (
      <SettledChoice label={label} chosen={phase.reply.actionId === action} />
    )
  }
  const sending = phase.kind === 'sending' && submittingActionId === action
  return (
    <>
      {mode === 'form' && phase.kind !== 'inactive' && <OutgoingSummary answering={answering} />}
      <Button
        type="button"
        size="sm"
        variant={props.variant === 'primary' ? 'default' : 'outline'}
        data-view-node="button"
        data-view-control
        aria-busy={sending || undefined}
        className="h-auto min-h-8 max-w-full self-start py-1.5 text-left whitespace-normal [overflow-wrap:anywhere] aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
        {...inertControlProps(controls)}
        onClick={() => answering.press(action)}
      >
        {sending && (
          <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
        )}
        {label}
      </Button>
    </>
  )
}

function SettledAnswer({ question }: { question: ViewFieldQuestion }) {
  const { phase } = useAnswering()
  const field =
    phase.kind === 'answered'
      ? phase.reply.fields.find((answered) => answered.id === question.id)
      : undefined
  return (
    <dl data-view-node="field" className="flex min-w-0 flex-col gap-0.5">
      <dt className="[overflow-wrap:anywhere]">{question.question}</dt>
      <dd className="font-medium whitespace-pre-wrap [overflow-wrap:anywhere]">
        {field ? answerWords(field) : translate('components.chat.viewReply.noAnswer', 'No answer')}
      </dd>
    </dl>
  )
}

export function FieldNode({ props }: { props: NodeProps }) {
  const { phase } = useAnswering()
  const question = asFieldQuestion(props.question)
  if (!question) {
    return null
  }
  return phase.kind === 'answered' ? (
    <SettledAnswer question={question} />
  ) : (
    <FieldControl question={question} />
  )
}
