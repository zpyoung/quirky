import { ImeInput } from '@/lib/ime-text-field'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useId, useRef, useState, type RefObject } from 'react'
import { Check, ChevronLeft, ChevronRight, CircleHelp, Pencil } from 'lucide-react'
import { cn } from '@/lib/utils'
import { translate } from '@/i18n/i18n'
import { isEditableTarget } from '@/lib/editable-target'
import type { AgentJournalFreeTextInput } from '../../../../shared/agent-session-journal-types'
import type { AskAnswerSelection, AskPrompt } from './native-chat-interactive-prompt'
import { NativeChatPromptCollapseToggle } from './NativeChatPromptCollapse'
import { useNativeChatPromptCardFocus } from './use-native-chat-prompt-card-focus'
import { useNativeChatQuestionAutoAdvance } from './use-native-chat-question-auto-advance'
import { useNativeChatQuestionKeys } from './use-native-chat-question-keys'

export type NativeChatQuestionCardProps = {
  prompt: AskPrompt
  isSubmitting?: boolean
  isCancelling?: boolean
  onAnswer: (selections: AskAnswerSelection[]) => void
  allowOther?: boolean | readonly boolean[]
  freeTextInputs?: readonly (AgentJournalFreeTextInput | undefined)[]
  /** Structured hosts require an answer for every question in the batch. */
  requireAllAnswers?: boolean
  renderQuestion?: (question: string) => React.ReactNode
  /** Dismiss the prompt (sends Escape to the agent). */
  onCancel: () => void
  /** Fold the card to a strip and give the input back, writing nothing; Escape does too. */
  onCollapse?: () => void
  /** Take focus when the card takes the input region; number keys pick while it holds. */
  shouldFocus?: boolean
  answerInputRef?: RefObject<HTMLInputElement | null>
}

const TYPED_ANSWER = -1

/** Single-select choices advance; multi-select and typed answers wait for confirmation. */
export function NativeChatQuestionCard({
  prompt,
  isSubmitting = false,
  isCancelling = false,
  onAnswer,
  allowOther = true,
  freeTextInputs,
  requireAllAnswers = false,
  renderQuestion,
  onCancel,
  onCollapse,
  shouldFocus = false,
  answerInputRef
}: NativeChatQuestionCardProps): React.JSX.Element {
  const cardRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const autoAdvance = useNativeChatQuestionAutoAdvance()
  const [index, setIndex] = useState(0)
  const [selections, setSelections] = useState<number[][]>(() => prompt.questions.map(() => []))
  const [otherText, setOtherText] = useState<string[]>(() =>
    prompt.questions.map((_, qi) => freeTextInputs?.[qi]?.initialValue ?? '')
  )
  useNativeChatPromptCardFocus(cardRef, shouldFocus, index)

  const total = prompt.questions.length
  const isLast = index === total - 1
  const q = prompt.questions[index]!
  const busy = isSubmitting || isCancelling
  const selected = selections[index] ?? []
  const questionAllowsOther = Array.isArray(allowOther) ? (allowOther[index] ?? false) : allowOther
  const freeTextInput = freeTextInputs?.[index]
  const answerPlaceholder =
    freeTextInput?.placeholder ??
    translate('components.native-chat.question.otherPlaceholder', 'Type your answer')

  const typedText = (qi: number, oth = otherText): string =>
    freeTextInputs?.[qi]?.allowEmpty ? (oth[qi] ?? '') : (oth[qi] ?? '').trim()

  // The draft survives picking a listed option, but is not sent unless chosen again.
  const typedAnswerChosen = (qi: number, sel = selections, oth = otherText): boolean =>
    (freeTextInputs?.[qi]?.allowEmpty === true && prompt.questions[qi]?.options.length === 0) ||
    ((sel[qi] ?? []).includes(TYPED_ANSWER) && typedText(qi, oth).length > 0)

  const chooseTypedAnswer = (qi: number): void => {
    setSelections((prev) => {
      const cur = prev[qi] ?? []
      if (cur.includes(TYPED_ANSWER)) {
        return prev
      }
      const chosen = prompt.questions[qi]?.multiSelect ? [...cur, TYPED_ANSWER] : [TYPED_ANSWER]
      return prev.map((s, i) => (i === qi ? chosen : s))
    })
  }

  const setOther = (qi: number, value: string): void => {
    if (busy) {
      return
    }
    autoAdvance.cancel()
    setOtherText((prev) => {
      const next = [...prev]
      next[qi] = value
      return next
    })
    if ((freeTextInput?.allowEmpty ? value : value.trim()).length > 0) {
      chooseTypedAnswer(qi)
    }
  }

  const answeredAt = (qi: number, sel = selections, oth = otherText): boolean =>
    (sel[qi] ?? []).some((choice) => choice !== TYPED_ANSWER) || typedAnswerChosen(qi, sel, oth)
  const currentAnswered = answeredAt(index)
  const currentTypedAnswerChosen = typedAnswerChosen(index)
  const anyAnswered = prompt.questions.some((_, i) => answeredAt(i))
  const fieldTakesFocus = q.options.length === 0 || (!q.multiSelect && currentTypedAnswerChosen)
  const focusOption = fieldTakesFocus ? -1 : (selected.find((pick) => pick >= 0) ?? 0)

  const goTo = (questionIndex: number): void => {
    if (busy || questionIndex < 0 || questionIndex >= total || questionIndex === index) {
      return
    }
    autoAdvance.cancel()
    const card = cardRef.current
    if (card?.contains(card.ownerDocument.activeElement)) {
      card.focus({ preventScroll: true })
    }
    setIndex(questionIndex)
  }

  // Use the just-picked snapshot, not the state from before the click.
  const advanceOrSubmit = (sel: number[][], oth: string[]): void => {
    if (!isLast) {
      goTo(index + 1)
      return
    }
    if (requireAllAnswers) {
      const missing = prompt.questions.findIndex((_, i) => !answeredAt(i, sel, oth))
      if (missing !== -1) {
        goTo(missing)
        return
      }
    }
    onAnswer(
      prompt.questions.map((_, i) => ({
        indices: (sel[i] ?? []).filter((choice) => choice !== TYPED_ANSWER),
        other: typedAnswerChosen(i, sel, oth) ? typedText(i, oth) : ''
      }))
    )
  }

  const pickOption = (optionIndex: number): void => {
    if (busy) {
      return
    }
    const picked = selected.includes(optionIndex)
    if (picked && !q.multiSelect) {
      return
    }
    const chosen = picked
      ? selected.filter((choice) => choice !== optionIndex)
      : q.multiSelect
        ? [...selected, optionIndex].sort((a, b) => a - b)
        : [optionIndex]
    const next = selections.map((s, i) => (i === index ? chosen : s))
    setSelections(next)
    autoAdvance.cancel()
    if (!q.multiSelect) {
      autoAdvance.schedule(() => advanceOrSubmit(next, otherText))
    }
  }

  const confirm = (fromKeyboard = false): void => {
    if (busy || (requireAllAnswers && !currentAnswered)) {
      return
    }
    autoAdvance.cancel()
    if (!isLast || anyAnswered) {
      advanceOrSubmit(selections, otherText)
    } else if (!fromKeyboard) {
      onCancel()
    }
  }
  useNativeChatQuestionKeys(cardRef, {
    enabled: !busy,
    paneNumberKeys: shouldFocus,
    optionCount: q.options.length,
    step: index,
    goTo,
    onPick: pickOption,
    onEnter: (optionIndex) => {
      if (!q.multiSelect && selected.includes(optionIndex)) {
        confirm(true)
      } else {
        pickOption(optionIndex)
      }
    }
  })

  const collapse = onCollapse
    ? (): void => {
        autoAdvance.cancel()
        onCollapse()
      }
    : undefined
  const affirmative = requireAllAnswers || currentAnswered || (isLast && anyAnswered)
  const label = isSubmitting
    ? translate('components.native-chat.question.sending', 'Sending…')
    : !affirmative
      ? translate('components.native-chat.question.skip', 'Skip')
      : isLast
        ? translate('components.native-chat.question.send', 'Submit')
        : translate('components.native-chat.question.next', 'Next')

  return (
    <div
      ref={cardRef}
      data-native-chat-prompt-card-focus={shouldFocus || undefined}
      role="group"
      aria-labelledby={titleId}
      aria-busy={busy}
      tabIndex={-1}
      className="min-w-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onKeyDown={(event) => {
        if (
          event.key === 'Escape' &&
          !event.nativeEvent.isComposing &&
          collapse &&
          !busy &&
          !isEditableTarget(event.target)
        ) {
          event.preventDefault()
          event.stopPropagation()
          collapse()
        }
      }}
    >
      <Card className="gap-0 border-primary py-0 shadow-xs">
        <header className="flex flex-wrap items-start gap-2 border-b border-border px-4 py-3">
          <CircleHelp aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <div className="min-w-36 flex-1">
            {q.header ? (
              <p className="text-2xs uppercase tracking-wide text-muted-foreground">{q.header}</p>
            ) : null}
            <div
              id={titleId}
              data-testid="native-chat-question-card-title"
              className="scrollbar-sleek max-h-[4lh] overflow-y-auto text-sm font-semibold [overflow-wrap:anywhere]"
            >
              {renderQuestion ? renderQuestion(q.question) : q.question}
            </div>
          </div>
          {total > 1 ? (
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {currentAnswered ? (
                <Check
                  aria-label={translate('components.native-chat.question.answered', 'Answered')}
                  className="size-3.5 text-primary"
                />
              ) : null}
              <span className="text-xs whitespace-nowrap text-muted-foreground">
                {translate('components.native-chat.question.stepOf', '{{value0}} of {{value1}}', {
                  value0: index + 1,
                  value1: total
                })}
              </span>
              <QuestionStepButton
                direction="previous"
                disabled={busy || index === 0}
                onClick={() => goTo(index - 1)}
              />
              <QuestionStepButton
                direction="next"
                disabled={busy || isLast}
                onClick={() => goTo(index + 1)}
              />
            </div>
          ) : null}
          {collapse ? (
            <NativeChatPromptCollapseToggle expanded disabled={busy} onToggle={collapse} />
          ) : null}
        </header>

        {q.options.length > 0 ? (
          <div className="scrollbar-sleek flex max-h-[25vh] flex-col gap-2 overflow-y-auto px-4 py-3">
            {q.options.map((opt, i) => (
              <OptionRow
                key={`${i}:${opt.label}`}
                badge={i + 1}
                initialFocus={i === focusOption}
                label={opt.label}
                description={opt.description}
                selected={selected.includes(i)}
                disabled={busy}
                onSelect={() => pickOption(i)}
              />
            ))}
          </div>
        ) : null}
        <footer
          className={cn(
            'flex flex-wrap items-end justify-end gap-2 px-4 py-2',
            q.options.length > 0 && 'border-t border-border'
          )}
        >
          {questionAllowsOther ? (
            <div className="flex min-w-36 flex-1 items-center gap-2 self-center">
              <span
                className={cn(
                  'flex size-6 shrink-0 items-center justify-center rounded-md',
                  currentTypedAnswerChosen
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground'
                )}
              >
                {currentTypedAnswerChosen ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : (
                  <Pencil aria-hidden="true" className="size-3.5" />
                )}
              </span>
              {/* Answers go to the provider, not the composer's command parser. */}
              {freeTextInput?.multiline ? (
                <Textarea
                  data-native-chat-prompt-card-focus-target={fieldTakesFocus || undefined}
                  disabled={busy}
                  value={otherText[index]}
                  onChange={(e) => setOther(index, e.target.value)}
                  onClick={autoAdvance.cancel}
                  placeholder={answerPlaceholder}
                  aria-label={answerPlaceholder}
                  className="scrollbar-sleek max-h-[20vh] min-w-0"
                />
              ) : (
                <ImeInput
                  ref={answerInputRef}
                  data-native-chat-prompt-card-focus-target={fieldTakesFocus || undefined}
                  disabled={busy}
                  value={otherText[index]}
                  onChange={(e) => setOther(index, e.target.value)}
                  // Tabbing past the field must not replace an already picked option.
                  onClick={() => {
                    if (!busy) {
                      autoAdvance.cancel()
                      if (typedText(index).length > 0) {
                        chooseTypedAnswer(index)
                      }
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      if (!e.repeat) {
                        confirm(true)
                      }
                    }
                  }}
                  placeholder={answerPlaceholder}
                  aria-label={answerPlaceholder}
                  className={cn(
                    'h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50',
                    currentTypedAnswerChosen || !otherText[index]
                      ? 'text-foreground'
                      : 'text-muted-foreground'
                  )}
                />
              )}
            </div>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              autoAdvance.cancel()
              onCancel()
            }}
          >
            {translate('components.native-chat.question.cancel', 'Cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={affirmative ? 'default' : 'outline'}
            disabled={busy || (requireAllAnswers && !currentAnswered)}
            onClick={() => confirm()}
          >
            {label}
          </Button>
        </footer>
      </Card>
    </div>
  )
}

function QuestionStepButton({
  direction,
  disabled,
  onClick
}: {
  direction: 'previous' | 'next'
  disabled: boolean
  onClick: () => void
}): React.JSX.Element {
  const previous = direction === 'previous'
  const label = previous
    ? translate('components.native-chat.question.previous', 'Previous question')
    : translate('components.native-chat.question.nextQuestion', 'Next question')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {previous ? <ChevronLeft /> : <ChevronRight />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function OptionRow({
  badge,
  initialFocus,
  label,
  description,
  selected,
  disabled,
  onSelect
}: {
  badge: number
  initialFocus: boolean
  label: string
  description?: string
  selected: boolean
  disabled: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={disabled}
      onClick={onSelect}
      aria-pressed={selected}
      data-native-chat-prompt-card-focus-target={initialFocus || undefined}
      className={cn(
        'h-auto w-full items-start justify-start gap-3 whitespace-normal border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        selected ? 'border-primary bg-accent focus-visible:border-primary' : 'border-border'
      )}
    >
      <span
        className={cn(
          'flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-medium',
          selected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
        )}
      >
        {selected ? <Check aria-hidden="true" className="size-3.5" /> : badge}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-card-foreground [overflow-wrap:anywhere]">
          {label}
        </span>
        {description ? (
          <span className="block whitespace-pre-wrap text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">
            {description}
          </span>
        ) : null}
      </span>
    </Button>
  )
}
