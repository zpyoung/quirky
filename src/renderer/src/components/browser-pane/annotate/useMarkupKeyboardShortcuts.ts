import { useEffect } from 'react'
import { browserGuestToolKeyFromEvent } from '../../../../../shared/browser-grab-types'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/app-keyboard-router'

export type PendingText = { x: number; y: number; initial: string }

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable
}

export type MarkupKeyboardParams = {
  pendingText: PendingText | null
  setPendingText: (value: PendingText | null) => void
  undo: () => void
  redo: () => void
  onCancel: () => void
  ownsKeys?: (event: KeyboardEvent) => boolean
}

// Window-level shortcuts for the markup overlay: Escape (close the open text box,
// else exit markup) and platform-correct undo/redo.
export function useMarkupKeyboardShortcuts(params: MarkupKeyboardParams): void {
  const { pendingText, setPendingText, undo, redo, onCancel, ownsKeys } = params
  useEffect(() => {
    const isMac = navigator.userAgent.includes('Mac')
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || (ownsKeys && !ownsKeys(event))) {
        return
      }
      if (event.key === 'Escape') {
        if (!pendingText && isTypingTarget(event.target)) {
          return
        }
        if (
          event.target instanceof Element &&
          event.target.closest(
            '[data-browser-palette-grip], [role="menu"], [role="dialog"], [role="listbox"]'
          )
        ) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (pendingText) {
          setPendingText(null)
        } else {
          onCancel()
        }
        return
      }
      if (isTypingTarget(event.target)) {
        return
      }
      const mod = isMac ? event.metaKey : event.ctrlKey
      if (mod && !event.altKey && browserGuestToolKeyFromEvent(event) === 'z') {
        event.preventDefault()
        event.stopPropagation()
        if (event.shiftKey) {
          redo()
        } else {
          undo()
        }
      }
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [pendingText, setPendingText, undo, redo, onCancel, ownsKeys])
}
