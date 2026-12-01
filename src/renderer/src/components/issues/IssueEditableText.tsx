import { useState } from 'react'
import { Textarea } from '@/components/ui/textarea'
import { ImeInput } from '@/lib/ime-text-field'

type IssueEditableTextProps = {
  value: string
  /** The issue revision the user started editing against, so a concurrent save shows as a conflict. */
  baseRevision: number
  multiline: boolean
  disabled: boolean
  ariaLabel: string
  placeholder?: string
  onCommit: (text: string, baseRevision: number) => Promise<void>
}

/** Text edited in place: saves on blur (and Enter for one line), and Escape discards the draft. */
export function IssueEditableText({
  value,
  baseRevision,
  multiline,
  disabled,
  ariaLabel,
  placeholder,
  onCommit
}: IssueEditableTextProps): React.JSX.Element {
  const [draft, setDraft] = useState<{ text: string; base: number } | null>(null)
  const text = draft?.text ?? value

  const commit = async (): Promise<void> => {
    const pending = draft
    if (!pending) {
      return
    }
    setDraft(null)
    if (pending.text !== value && (!multiline ? pending.text.trim().length > 0 : true)) {
      await onCommit(pending.text, pending.base)
    }
  }

  const handleChange = (next: string): void =>
    setDraft((current) => ({ text: next, base: current?.base ?? baseRevision }))

  if (multiline) {
    return (
      <Textarea
        value={text}
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        className="min-h-24"
        onChange={(event) => handleChange(event.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            setDraft(null)
          }
        }}
      />
    )
  }
  return (
    <ImeInput
      value={text}
      disabled={disabled}
      aria-label={ariaLabel}
      placeholder={placeholder}
      maxLength={300}
      className="w-full rounded-md border border-transparent bg-transparent px-1 py-0.5 text-lg font-semibold text-foreground outline-none hover:border-border focus-visible:border-ring disabled:opacity-70"
      onChange={(event) => handleChange(event.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.currentTarget.blur()
        } else if (event.key === 'Escape') {
          setDraft(null)
        }
      }}
    />
  )
}
