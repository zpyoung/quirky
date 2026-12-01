import { useEffect, useRef, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ImeInput } from '@/lib/ime-text-field'

export type TextSaveOutcome = { kind: 'saved' | 'conflict' } | { kind: 'error'; message: string }

type IssueEditableTextProps = {
  value: string
  /** The issue revision the user started editing against, so a concurrent save shows as a conflict. */
  baseRevision: number
  multiline: boolean
  disabled: boolean
  ariaLabel: string
  placeholder?: string
  onCommit: (text: string, baseRevision: number) => Promise<TextSaveOutcome>
}

/**
 * Text edited in place: saves on blur (and Enter for one line), and Escape discards the draft. A
 * failed save keeps the draft with an inline retry; a conflict hands the draft to the conflict picker.
 */
export function IssueEditableText({
  value,
  baseRevision,
  multiline,
  disabled,
  ariaLabel,
  placeholder,
  onCommit
}: IssueEditableTextProps): React.JSX.Element {
  // a null base means the draft was typed during a save and rebases onto the revision that save produced
  const [draft, setDraft] = useState<{ text: string; base: number | null } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [resaveQueued, setResaveQueued] = useState(false)
  const saving = useRef(false)
  const latestText = useRef<string | null>(null)
  const text = draft?.text ?? value

  const commit = async (): Promise<void> => {
    const pending = draft
    if (!pending || saving.current) {
      return
    }
    if (pending.text === value || (!multiline && pending.text.trim().length === 0)) {
      latestText.current = null
      setDraft(null)
      setError(null)
      return
    }
    saving.current = true
    const sentBase = pending.base ?? baseRevision
    try {
      const outcome = await onCommit(pending.text, sentBase)
      if (outcome.kind === 'error') {
        setError(outcome.message)
        return
      }
      setError(null)
      const newer = latestText.current
      if (newer === null || newer === pending.text) {
        latestText.current = null
        setDraft(null)
      } else if (outcome.kind === 'saved') {
        setDraft({ text: newer, base: null })
        setResaveQueued(true)
      } else {
        // keep the stale base so the newer text also goes through the conflict picker
        setDraft({ text: newer, base: sentBase })
      }
    } finally {
      saving.current = false
    }
  }

  const commitRef = useRef(commit)
  useEffect(() => {
    commitRef.current = commit
  })
  useEffect(() => {
    if (resaveQueued) {
      setResaveQueued(false)
      void commitRef.current()
    }
  }, [resaveQueued])

  const discard = (): void => {
    latestText.current = null
    setDraft(null)
    setError(null)
  }

  const handleChange = (next: string): void => {
    latestText.current = next
    setDraft((current) => ({ text: next, base: current ? current.base : baseRevision }))
  }

  const errorRow = error ? (
    <p role="alert" className="flex items-center gap-2 text-xs text-destructive">
      <span className="min-w-0 flex-1">{error}</span>
      <Button
        variant="outline"
        size="xs"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => void commit()}
      >
        {translate('issues.pane.retrySave', 'Retry')}
      </Button>
    </p>
  ) : null

  if (multiline) {
    return (
      <div className="flex flex-col gap-1">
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
              discard()
            }
          }}
        />
        {errorRow}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-1">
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
            discard()
          }
        }}
      />
      {errorRow}
    </div>
  )
}
