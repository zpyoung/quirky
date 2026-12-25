import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type { ViewReplyValue } from '../../../../../../shared/view-spec/view-interaction-types'
import type { ViewFieldQuestion } from '../../../../../../shared/view-spec/view-spec-types'
import { inertControlProps } from '../view-reply/use-view-answering'
import { confirmWords, fieldProblemWords } from '../view-reply/view-answer-words'
import { useAnswering } from './view-runtime'

type ChoiceOption = { value: string | boolean; label: string; description?: string }

const CHOICE_CLASS =
  'flex w-fit max-w-full min-w-0 items-start gap-2 text-sm leading-normal font-normal has-aria-disabled:cursor-not-allowed has-aria-disabled:opacity-50 has-disabled:cursor-not-allowed has-disabled:opacity-50'

/** Its label names the choice; the longer description only describes it. */
const choiceAria = (id: string, option: ChoiceOption) => ({
  'aria-labelledby': id,
  'aria-describedby': option.description ? `${id}-description` : undefined
})

function ChoiceText({ id, option }: { id: string; option: ChoiceOption }) {
  return (
    <span className="flex min-w-0 flex-col [overflow-wrap:anywhere]">
      <span id={id}>{option.label}</span>
      {option.description && (
        <span id={`${id}-description`} className="text-xs text-muted-foreground">
          {option.description}
        </span>
      )}
    </span>
  )
}

/** The ids and state every control of one field is described by. */
type FieldAria = { labelId: string; describedBy: string | undefined; invalid: boolean }

function OneOf({
  question,
  options,
  aria
}: {
  question: ViewFieldQuestion
  options: ChoiceOption[]
  aria: FieldAria
}) {
  const { entries, controls, change } = useAnswering()
  const name = useId()
  const chosen = entries[question.id]
  return (
    <div
      role="radiogroup"
      aria-labelledby={aria.labelId}
      aria-describedby={aria.describedBy}
      aria-invalid={aria.invalid || undefined}
      aria-required={question.required || undefined}
      className="flex min-w-0 flex-col gap-1.5"
    >
      {options.map((option, index) => (
        <Label key={String(option.value)} className={CHOICE_CLASS}>
          <input
            type="radio"
            name={name}
            data-view-control
            className="mt-1 shrink-0 rounded-full accent-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
            checked={chosen === option.value}
            {...choiceAria(`${name}-${index}`, option)}
            {...inertControlProps(controls)}
            onChange={() => change(question.id, option.value)}
          />
          <ChoiceText id={`${name}-${index}`} option={option} />
        </Label>
      ))}
      {question.required !== true && chosen !== undefined && controls === 'live' && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-view-control
          className="self-start"
          onClick={(event) => {
            change(question.id, undefined)
            // this button goes away with the answer
            event.currentTarget.parentElement?.querySelector('input')?.focus()
          }}
        >
          {translate('components.chat.viewReply.clear', 'Clear')}
        </Button>
      )}
    </div>
  )
}

function AnyOf({
  question,
  options,
  aria
}: {
  question: ViewFieldQuestion
  options: ChoiceOption[]
  aria: FieldAria
}) {
  const { entries, controls, change } = useAnswering()
  const name = useId()
  const entry = entries[question.id]
  const chosen = Array.isArray(entry) ? entry : []
  return (
    <div
      role="group"
      aria-labelledby={aria.labelId}
      aria-describedby={aria.describedBy}
      className="flex min-w-0 flex-col gap-1.5"
    >
      {options.map((option, index) => (
        <Label key={String(option.value)} className={CHOICE_CLASS}>
          <Checkbox
            data-view-control
            className="mt-0.5"
            aria-invalid={aria.invalid || undefined}
            checked={chosen.some((value) => value === option.value)}
            {...choiceAria(`${name}-${index}`, option)}
            {...inertControlProps(controls)}
            onCheckedChange={(checked) =>
              change(
                question.id,
                options.flatMap(({ value }) =>
                  typeof value === 'string' &&
                  (value === option.value ? checked === true : chosen.includes(value))
                    ? [value]
                    : []
                )
              )
            }
          />
          <ChoiceText id={`${name}-${index}`} option={option} />
        </Label>
      ))}
    </div>
  )
}

const entryText = (entry: ViewReplyValue | undefined): string =>
  entry === undefined ? '' : String(entry)

function Typed({ question, aria }: { question: ViewFieldQuestion; aria: FieldAria }) {
  const { entries, controls, change } = useAnswering()
  const props = {
    'data-view-control': true,
    'aria-labelledby': aria.labelId,
    'aria-describedby': aria.describedBy,
    'aria-invalid': aria.invalid || undefined,
    'aria-required': question.required || undefined,
    readOnly: controls === 'held',
    className: 'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
    value: entryText(entries[question.id]),
    ...inertControlProps(controls)
  }
  if (question.type === 'text' && question.multiline === true) {
    return (
      <Textarea {...props} rows={3} onChange={(event) => change(question.id, event.target.value)} />
    )
  }
  // text, not `number`: that type hides a mistyped entry and changes it on scroll
  return (
    <Input
      {...props}
      type="text"
      inputMode={question.type === 'number' ? 'decimal' : undefined}
      autoComplete="off"
      onChange={(event) => change(question.id, event.target.value)}
    />
  )
}

/** One question of a form, with its control and what is wrong with the entry. */
export function FieldControl({ question }: { question: ViewFieldQuestion }) {
  const { problemIds } = useAnswering()
  const labelId = useId()
  const problemId = useId()
  const invalid = problemIds.has(question.id)
  const aria: FieldAria = { labelId, describedBy: invalid ? problemId : undefined, invalid }
  let control
  switch (question.type) {
    case 'select':
      control = <OneOf question={question} options={question.options ?? []} aria={aria} />
      break
    case 'confirm':
      control = (
        <OneOf
          question={question}
          options={[true, false].map((value) => ({ value, label: confirmWords(value) }))}
          aria={aria}
        />
      )
      break
    case 'multiselect':
      control = <AnyOf question={question} options={question.options ?? []} aria={aria} />
      break
    default:
      control = <Typed question={question} aria={aria} />
  }
  return (
    <div
      data-view-node="field"
      data-view-field={question.id}
      className="flex min-w-0 flex-col gap-1.5"
    >
      {question.header && (
        <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {question.header}
        </div>
      )}
      <div id={labelId} className="font-medium [overflow-wrap:anywhere]">
        {question.question}
        {question.required !== true && (
          <span className="font-normal text-muted-foreground">
            {' '}
            {translate('components.chat.viewReply.optional', '(optional)')}
          </span>
        )}
      </div>
      {control}
      {invalid && (
        <p id={problemId} className="text-xs text-destructive [overflow-wrap:anywhere]">
          {fieldProblemWords(question)}
        </p>
      )}
    </div>
  )
}
