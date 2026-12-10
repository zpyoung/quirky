import { createElement, type SetStateAction } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import { MobileNativeChatSuggestion } from './MobileNativeChatSuggestion'

const gestures = vi.hoisted(() => ({
  end: (_event: { translationX: number }, _success: boolean) => {}
}))
vi.mock('react-native', () => ({ Pressable: 'Pressable', Text: 'Text' }))
vi.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: 'GestureHandlerRootView',
  GestureDetector: 'GestureDetector',
  Gesture: {
    Pan: () => {
      const pan = {
        runOnJS: () => pan,
        activeOffsetX: () => pan,
        failOffsetX: () => pan,
        failOffsetY: () => pan,
        onEnd: (callback: typeof gestures.end) => {
          gestures.end = callback
          return pan
        }
      }
      return pan
    }
  }
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({ useMobileColorScheme: () => 'light' }))
vi.mock('../theme/themed-styles', () => ({ themedStyleSheet: (style: () => unknown) => style() }))

const suggestion = 'Add a focused regression test.'

function mountSuggestion() {
  let draft = ''
  const setDraft = (action: SetStateAction<string>): void => {
    draft = typeof action === 'function' ? action(draft) : action
  }
  let renderer!: ReactTestRenderer
  act(() => {
    renderer = create(createElement(MobileNativeChatSuggestion, { text: suggestion, setDraft }))
  })
  return {
    tap: () =>
      renderer.root.findByProps({ testID: 'native-chat-prompt-suggestion' }).props.onPress(),
    readDraft: () => draft,
    type: setDraft,
    close: () => act(() => renderer.unmount())
  }
}

describe('next-message suggestion', () => {
  it('copies a tap into the empty draft without overwriting later typing', () => {
    const card = mountSuggestion()
    try {
      card.tap()
      expect(card.readDraft()).toBe(suggestion)
      card.type('I am still writing')
      card.tap()
      expect(card.readDraft()).toBe('I am still writing')
    } finally {
      card.close()
    }
  })

  it('accepts a deliberate right swipe and ignores swipes after the chat has changed', () => {
    const card = mountSuggestion()
    const swipe = gestures.end
    try {
      swipe({ translationX: -60 }, true)
      swipe({ translationX: 16 }, true)
      swipe({ translationX: 60 }, false)
      expect(card.readDraft()).toBe('')
      swipe({ translationX: 60 }, true)
      expect(card.readDraft()).toBe(suggestion)
      card.type('')
    } finally {
      card.close()
    }
    swipe({ translationX: 60 }, true)
    expect(card.readDraft()).toBe('')
  })
})
