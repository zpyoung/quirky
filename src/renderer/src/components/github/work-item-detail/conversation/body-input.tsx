import React, { useEffect, useRef } from 'react'
import { GitHubMarkdownComposer } from '@/components/github/GitHubMarkdownComposer'
import { isScreenSubmitShortcut } from '@/lib/screen-submit-shortcut'
import type { MentionOption } from '../mentions/options'
import { MentionTextarea } from '../mentions/textarea'

type BodyInputSize = 'comment' | 'reply' | 'description'

const TEXTAREA_BASE =
  'scrollbar-sleek w-full rounded-md border border-input px-3 py-2 text-[13px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'

const SIZES: Record<
  BodyInputSize,
  { rows: number; textarea: string; wrapper?: string; composer: string }
> = {
  comment: {
    rows: 4,
    textarea: `${TEXTAREA_BASE} block h-20 max-h-[240px] min-h-20 resize-none overflow-y-auto bg-card pb-12 pr-12 leading-5`,
    wrapper: 'flex min-h-20 w-full items-stretch',
    composer: 'min-h-28 pb-14 pr-14'
  },
  reply: {
    rows: 3,
    textarea: `${TEXTAREA_BASE} min-h-20 resize-y bg-transparent`,
    composer: 'min-h-24'
  },
  description: {
    rows: 12,
    textarea: `${TEXTAREA_BASE} block min-h-64 resize-y bg-background font-mono leading-5`,
    wrapper: 'flex min-h-64 w-full items-stretch',
    composer: 'min-h-64'
  }
}

/** Issues use the rich Markdown composer; pull requests use a plain field with @mentions. */
export function ConversationBodyInput({
  itemType,
  size,
  value,
  placeholder,
  disabled,
  autoFocus = false,
  mentionOptions,
  onChange,
  onSubmit,
  onCancel
}: {
  itemType: 'issue' | 'pr'
  size: BodyInputSize
  value: string
  placeholder: string
  disabled: boolean
  autoFocus?: boolean
  mentionOptions: MentionOption[]
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel?: () => void
}): React.JSX.Element {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const { rows, textarea, wrapper, composer } = SIZES[size]

  useEffect(() => {
    if (!autoFocus) {
      return
    }
    const frame = requestAnimationFrame(() => textareaRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [autoFocus])

  useEffect(() => {
    if (size !== 'comment') {
      return
    }
    const frame = requestAnimationFrame(() => {
      const element = textareaRef.current
      if (element) {
        element.style.height = 'auto'
        element.style.height = `${Math.max(80, Math.min(element.scrollHeight, 240))}px`
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [size, value])

  if (itemType === 'issue') {
    return (
      <GitHubMarkdownComposer
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        minHeightClassName={composer}
        onSubmitShortcut={onSubmit}
      />
    )
  }
  return (
    <MentionTextarea
      textareaRef={textareaRef}
      value={value}
      onValueChange={onChange}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && onCancel && !disabled) {
          event.preventDefault()
          onCancel()
        } else if (isScreenSubmitShortcut(event)) {
          event.preventDefault()
          onSubmit()
        }
      }}
      placeholder={placeholder}
      rows={rows}
      mentionOptions={mentionOptions}
      wrapperClassName={wrapper}
      className={textarea}
    />
  )
}
