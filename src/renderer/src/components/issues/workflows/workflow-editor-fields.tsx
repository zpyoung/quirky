import React, { useState } from 'react'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

export type FieldOption<TValue extends string> = { value: TValue; label: string }

/** A label, its control and an optional hint, in the house form layout. */
export function FieldRow({
  label,
  hint,
  children
}: {
  label: string
  hint?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs">{label}</Label>
      {children}
      {hint ? <p className="text-2xs text-muted-foreground">{hint}</p> : null}
    </div>
  )
}

/** The options plus the stored value when it is not among them, so opening a step never rewrites its file. */
export function withCurrentOption(
  options: readonly FieldOption<string>[],
  current: string | undefined
): FieldOption<string>[] {
  return current === undefined || options.some((option) => option.value === current)
    ? [...options]
    : [...options, { value: current, label: current }]
}

/** Single choice from a known list. */
export function OptionSelect<TValue extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className
}: {
  value: TValue
  options: readonly FieldOption<TValue>[]
  onChange: (value: TValue) => void
  ariaLabel: string
  className?: string
}): React.JSX.Element {
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        const match = options.find((option) => option.value === next)
        if (match) {
          onChange(match.value)
        }
      }}
    >
      <SelectTrigger size="sm" aria-label={ariaLabel} className={className}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** One of a few mutually exclusive choices shown side by side. */
export function ChoiceToggle<TValue extends string>({
  value,
  options,
  onChange,
  ariaLabel
}: {
  value: TValue
  options: readonly FieldOption<TValue>[]
  onChange: (value: TValue) => void
  ariaLabel: string
}): React.JSX.Element {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      value={value}
      aria-label={ariaLabel}
      className="flex-wrap"
      onValueChange={(next) => {
        const match = options.find((option) => option.value === next)
        if (match) {
          onChange(match.value)
        }
      }}
    >
      {options.map((option) => (
        <ToggleGroupItem key={option.value} value={option.value}>
          {option.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

/** Comma separated names; commits on blur or Enter so a trailing comma is not eaten while typing. */
export function CommaListInput({
  value,
  onCommit,
  ariaLabel,
  placeholder
}: {
  value: readonly string[]
  onCommit: (next: string[]) => void
  ariaLabel: string
  placeholder?: string
}): React.JSX.Element {
  const [text, setText] = useState(value.join(', '))
  const valueKey = value.join('\n')
  const [seenKey, setSeenKey] = useState(valueKey)
  if (seenKey !== valueKey) {
    setSeenKey(valueKey)
    setText(value.join(', '))
  }
  const commit = (): void => {
    const next = text
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
    setText(next.join(', '))
    if (next.join('\n') !== valueKey) {
      onCommit(next)
    }
  }
  return (
    <Input
      value={text}
      aria-label={ariaLabel}
      placeholder={placeholder}
      className="h-8 text-xs"
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          commit()
        }
      }}
    />
  )
}

/** A whole number within `min` and `max`; commits on blur and snaps back when the text is not valid. */
export function WorkflowNumberInput({
  value,
  min,
  max,
  onCommit,
  ariaLabel,
  className
}: {
  value: number
  min: number
  max: number
  onCommit: (next: number) => void
  ariaLabel: string
  className?: string
}): React.JSX.Element {
  const [text, setText] = useState(String(value))
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    setText(String(value))
  }
  const commit = (): void => {
    const parsed = Number(text.trim())
    if (text.trim() === '' || !Number.isSafeInteger(parsed)) {
      setText(String(value))
      return
    }
    const clamped = Math.min(max, Math.max(min, parsed))
    setText(String(clamped))
    if (clamped !== value) {
      onCommit(clamped)
    }
  }
  return (
    <Input
      inputMode="numeric"
      value={text}
      aria-label={ariaLabel}
      className={className ?? 'h-8 w-20 text-xs'}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          commit()
        }
      }}
    />
  )
}
