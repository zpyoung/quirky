import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { translate } from '@/i18n/i18n'
import type { InboxItemAnswerOption } from '../../../../../shared/avatar/avatar-types'

export type DecisionAnswer = { optionId?: string; text?: string }

/** A failed action, shown where the action was taken instead of as a toast. */
export function DecisionActionError({ error }: { error: string | null }): React.JSX.Element | null {
  if (error === null) {
    return null
  }
  return (
    <div
      role="alert"
      data-testid="decision-action-error"
      className="flex items-center gap-2 text-sm"
    >
      <Badge variant="destructive">
        {translate('components.avatar.blocks.actionFailed', 'Not sent')}
      </Badge>
      <span className="min-w-0 text-destructive">{error}</span>
    </div>
  )
}

/** One button per option, plus a free-text field when `allowText` is set; either sends an answer. */
export function DecisionAnswerControls({
  options,
  allowText,
  disabled,
  onAnswer
}: {
  options: readonly (InboxItemAnswerOption & { description?: string })[]
  allowText: boolean
  disabled: boolean
  onAnswer: (answer: DecisionAnswer) => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const trimmed = text.trim()
  const submitText = (): void => {
    if (trimmed !== '' && !disabled) {
      onAnswer({ text: trimmed })
    }
  }
  return (
    <div className="flex flex-col gap-2" data-testid="decision-answer-controls">
      {options.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {options.map((option) => (
            <Button
              key={option.id}
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              title={option.description}
              onClick={() => onAnswer({ optionId: option.id })}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}
      {allowText ? (
        <div className="flex items-center gap-1.5">
          <Input
            value={text}
            disabled={disabled}
            className="min-w-0 flex-1"
            aria-label={translate(
              'components.avatar.blocks.answerPlaceholder',
              'Or type a different answer'
            )}
            placeholder={translate(
              'components.avatar.blocks.answerPlaceholder',
              'Or type a different answer'
            )}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                submitText()
              }
            }}
          />
          <Button
            type="button"
            size="sm"
            disabled={disabled || trimmed === ''}
            onClick={submitText}
          >
            {translate('components.avatar.blocks.send', 'Send')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
