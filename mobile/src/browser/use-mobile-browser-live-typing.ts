import { useCallback, useEffect, useRef, useState } from 'react'
import type { TextInput, TextInputKeyPressEvent } from 'react-native'
import { reportedLiveInputComposing } from '../platform/live-input-composing-range'
import { useTerminalTextFieldSubmitBinding } from '../terminal/use-terminal-text-field-submit-binding'
import type { BrowserPageInputQueue, BrowserTypingStep } from './browser-page-input-queue'

const graphemes =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null
const wholeDelete = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u

export function browserTypingSteps(previous: string, next: string): BrowserTypingStep[] {
  let common = 0
  while (common < previous.length && previous[common] === next[common]) {
    common++
  }
  if (common < previous.length) {
    if (graphemes) {
      common = graphemes.segment(previous).containing(common)?.index ?? common
    } else if (common > 0 && /[\uD800-\uDBFF]/u.test(previous[common - 1])) {
      common--
    }
  }
  const removed = previous.slice(common)
  let deletes = 0
  if (graphemes) {
    for (const { segment } of graphemes.segment(removed)) {
      deletes += wholeDelete.test(segment) ? 1 : [...segment].length
    }
  } else {
    deletes = [...removed].length
  }
  const steps: BrowserTypingStep[] = Array.from({ length: deletes }, () => ({ key: 'Backspace' }))
  if (next.length > common) {
    steps.push({ text: next.slice(common) })
  }
  return steps
}

export function useMobileBrowserLiveTyping(
  queue: BrowserPageInputQueue,
  sendSteps: (steps: readonly BrowserTypingStep[]) => Promise<boolean>
) {
  const input = useRef<TextInput | null>(null)
  const sent = useRef('')
  const draft = useRef('')
  const [value, setValue] = useState('')
  const [focused, setFocused] = useState(false)
  const reset = useCallback(() => {
    sent.current = ''
    draft.current = ''
    setValue('')
  }, [])
  useEffect(() => queue.onFocusMove(reset), [queue, reset])

  function deliver(steps: BrowserTypingStep[]) {
    if (steps.length > 0) {
      void sendSteps(steps).then((delivered) => {
        if (!delivered) {
          reset()
          input.current?.blur()
        }
      })
    }
  }

  function apply(next: string, composing: boolean) {
    draft.current = next
    setValue(next)
    if (!composing) {
      deliver(browserTypingSteps(sent.current, next))
      sent.current = next
      // The hidden field mirrors only the most recent typing, not the host's entire document.
      if (next.length > 256) {
        reset()
      }
    }
  }

  function pressKey(key: string) {
    deliver([...browserTypingSteps(sent.current, draft.current), { key }])
    reset()
  }

  const submit = () => pressKey('Enter')
  const bind = useTerminalTextFieldSubmitBinding(input, submit, undefined, (text) =>
    apply(text, false)
  )
  return {
    focused,
    pressKey,
    focus: () => input.current?.focus(),
    blur: () => input.current?.blur(),
    inputProps: {
      value,
      ref: bind,
      onChange: ({ nativeEvent }: { nativeEvent: { text: string; isComposing?: boolean } }) =>
        apply(nativeEvent.text, reportedLiveInputComposing(nativeEvent.isComposing) === true),
      onKeyPress: ({ nativeEvent }: TextInputKeyPressEvent) => {
        if (nativeEvent.key === 'Backspace' && draft.current === '') {
          deliver([{ key: 'Backspace' }])
        }
      },
      onSubmitEditing: submit,
      onFocus: () => {
        reset()
        setFocused(true)
      },
      onBlur: () => {
        setFocused(false)
        reset()
      }
    }
  }
}
