import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'

export type BrainstormChoice<T extends string = string> = {
  id: T
  label: string
  description?: string
  recommended?: boolean
}

/** One pick from a short list, drawn the way the ask question rows are. */
export function BrainstormChoiceList<T extends string>({
  label,
  choices,
  value,
  disabled,
  onChange
}: {
  label: string
  choices: readonly BrainstormChoice<T>[]
  value: T | null
  disabled: boolean
  onChange: (id: T) => void
}): React.JSX.Element {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="divide-y divide-border/60 overflow-hidden rounded-md border border-border"
    >
      {choices.map((choice) => {
        const selected = value === choice.id
        return (
          <button
            key={choice.id}
            type="button"
            role="radio"
            aria-checked={selected}
            data-brainstorm-choice={choice.id}
            disabled={disabled}
            onClick={() => onChange(choice.id)}
            className={cn(
              'flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors hover:bg-accent disabled:pointer-events-none',
              selected && 'bg-accent'
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-input',
                selected ? 'border-primary bg-primary text-primary-foreground' : 'text-transparent'
              )}
            >
              <span className="size-2 rounded-full bg-current" />
            </span>
            <span className="min-w-0">
              <span className="block break-words text-sm text-foreground">
                {choice.label}
                {choice.recommended ? (
                  <Badge variant="outline" className="ml-2">
                    {translate('components.chat.brainstorm.recommended', 'Recommended')}
                  </Badge>
                ) : null}
              </span>
              {choice.description ? (
                <span className="block break-words text-xs text-muted-foreground">
                  {choice.description}
                </span>
              ) : null}
            </span>
          </button>
        )
      })}
    </div>
  )
}
