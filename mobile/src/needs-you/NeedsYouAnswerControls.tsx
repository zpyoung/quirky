import { useState } from 'react'
import { TextInput, View } from 'react-native'
import {
  acceptsTerminalReply,
  type NeedsYouItem
} from '../../../src/shared/needs-you/needs-you-types'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { NeedsYouButton } from './NeedsYouButton'
import type { NeedsYouAnswer } from './needs-you-operations'
import { itemTitle } from './needs-you-item-text'
import { needsYouStyles as styles } from './needs-you-styles'

const DENYING_OPTION = /^(deny|reject|no|stop)$/i

/** Rejecting a floor item or a watcher approval is answered with a reason the source reads. */
function rejectNeedsReason(item: NeedsYouItem): boolean {
  return item.floor !== null || item.kind === 'heimdall-approval'
}

function optionLabel(item: NeedsYouItem, id: string, fallback: string): string {
  return item.answerOptions?.find((option) => option.id === id)?.label ?? fallback
}

/**
 * The answer controls an item's shape calls for: its options, approve and reject, or allow and
 * deny. Items answered at their source get none. `namedAffirmative` is the floor detail's destructive
 * button, which names the action (the item's own approve label, else its title) instead of saying
 * Approve. With it, no option is highlighted unless the item recommends one.
 */
export function NeedsYouAnswerControls({
  item,
  busy,
  namedAffirmative = false,
  onAnswer,
  onFocusChange
}: {
  item: NeedsYouItem
  busy: boolean
  namedAffirmative?: boolean
  onAnswer: (answer: NeedsYouAnswer) => void
  onFocusChange?: (focused: boolean) => void
}) {
  useMobileColorScheme()
  const [draft, setDraft] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const options = item.answerOptions ?? []

  const optionTone = (option: (typeof options)[number], index: number) => {
    if (namedAffirmative) {
      return option.recommended ? 'destructive' : 'default'
    }
    return (option.recommended ?? (index === 0 && !DENYING_OPTION.test(option.id)))
      ? 'primary'
      : 'default'
  }

  const textInput = (value: string, placeholder: string, onChange: (text: string) => void) => (
    <TextInput
      accessibilityLabel={placeholder}
      style={styles.textInput}
      value={value}
      placeholder={placeholder}
      placeholderTextColor={colors.textMuted}
      multiline={rejecting}
      onChangeText={onChange}
      onFocus={() => onFocusChange?.(true)}
      onBlur={() => onFocusChange?.(false)}
    />
  )

  const textAnswer = (
    <View style={styles.textAnswer}>
      {textInput(draft, 'Your answer', setDraft)}
      <NeedsYouButton
        label="Send answer"
        disabled={busy || draft.trim() === ''}
        onPress={() => onAnswer({ text: draft.trim() })}
      />
    </View>
  )

  switch (item.answerShape) {
    case 'options':
    case 'allow-deny':
      if (options.length === 0) {
        return textAnswer
      }
      return (
        <View style={styles.actions}>
          {options.map((option, index) => (
            <NeedsYouButton
              key={option.id}
              label={option.label}
              disabled={busy}
              tone={optionTone(option, index)}
              onPress={() => onAnswer({ optionId: option.id })}
            />
          ))}
        </View>
      )
    case 'approve-reject': {
      const needsReason = rejectNeedsReason(item)
      return (
        <View style={styles.controls}>
          <View style={styles.actions}>
            <NeedsYouButton
              label={optionLabel(item, 'approve', namedAffirmative ? itemTitle(item) : 'Approve')}
              disabled={busy}
              tone={namedAffirmative ? 'destructive' : 'primary'}
              onPress={() => onAnswer({ optionId: 'approve' })}
            />
            <NeedsYouButton
              label={needsReason ? 'Reject…' : optionLabel(item, 'reject', 'Reject')}
              disabled={busy}
              onPress={() => (needsReason ? setRejecting(true) : onAnswer({ optionId: 'reject' }))}
            />
          </View>
          {rejecting ? (
            <View style={styles.textAnswer}>
              {textInput(draft, 'Why not? The source reads this', setDraft)}
              <NeedsYouButton
                label="Send rejection"
                disabled={busy || draft.trim() === ''}
                onPress={() => onAnswer({ optionId: 'reject', text: draft.trim() })}
              />
            </View>
          ) : null}
        </View>
      )
    }
    case 'none':
      return acceptsTerminalReply(item) ? textAnswer : null
  }
}
