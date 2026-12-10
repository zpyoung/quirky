import { useEffect, useEffectEvent, type RefObject } from 'react'
import { isEditableTarget } from '@/lib/editable-target'
import { isInNativeChatPaneOf } from './use-native-chat-prompt-card-focus'

/** A docked question handles keys only while the card itself has focus. */
export function useNativeChatQuestionKeys(
  cardRef: RefObject<HTMLElement | null>,
  {
    enabled,
    paneNumberKeys,
    optionCount,
    step,
    goTo,
    onPick,
    onEnter
  }: {
    enabled: boolean
    paneNumberKeys: boolean
    optionCount: number
    step: number
    goTo: (step: number) => void
    onPick: (optionIndex: number) => void
    onEnter: (optionIndex: number) => void
  }
): void {
  const onKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    const target = event.target instanceof Element ? event.target : null
    const card = cardRef.current
    const isNumberKey = /^[1-9]$/.test(event.key)
    if (
      !card ||
      event.defaultPrevented ||
      isEditableTarget(target) ||
      target?.closest('a, [data-native-chat-find-bar], [data-queued-message-editor]') ||
      (!card.contains(target) &&
        !(paneNumberKeys && isNumberKey && isInNativeChatPaneOf(card, target)))
    ) {
      return
    }
    const focusedRow = target?.closest('button[aria-pressed]')
    if (
      event.repeat ||
      event.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      (event.shiftKey && !isNumberKey)
    ) {
      if (event.key === 'Enter' && focusedRow) {
        event.preventDefault()
      }
      return
    }
    if (isNumberKey) {
      const optionIndex = Number(event.key) - 1
      if (optionIndex < optionCount) {
        event.preventDefault()
        onPick(optionIndex)
      }
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      goTo(step + (event.key === 'ArrowLeft' ? -1 : 1))
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const rows = Array.from(card.querySelectorAll('button[aria-pressed]'))
      if (rows.length === 0) {
        return
      }
      const focusedIndex = focusedRow ? rows.indexOf(focusedRow) : -1
      const nextIndex =
        focusedIndex === -1
          ? event.key === 'ArrowDown'
            ? 0
            : rows.length - 1
          : (focusedIndex + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
      event.preventDefault()
      const row = rows[nextIndex]
      if (row instanceof HTMLButtonElement) {
        row.focus()
      }
    } else if (event.key === 'Enter' && focusedRow) {
      event.preventDefault()
      onEnter(Array.from(card.querySelectorAll('button[aria-pressed]')).indexOf(focusedRow))
    }
  })
  useEffect(() => {
    const scope: Document | HTMLElement | null = paneNumberKeys ? document : cardRef.current
    if (enabled && scope) {
      const receive = (event: Event): void => {
        if (event instanceof KeyboardEvent) {
          onKeyDown(event)
        }
      }
      scope.addEventListener('keydown', receive)
      return () => scope.removeEventListener('keydown', receive)
    }
    return undefined
  }, [cardRef, enabled, paneNumberKeys])
}
