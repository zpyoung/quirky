import { useCallback, useLayoutEffect, useRef, type PointerEvent } from 'react'
import {
  getRemoteBrowserKeyboardShortcut,
  getRemoteBrowserKeypressKey
} from './remote-browser-keyboard'

import type { SendRemoteBrowserKeyboardInput } from './use-remote-browser-page-keyboard'
const TAP_SLOP_PX = 10

function imeKey(inputType: string): string | null {
  switch (inputType) {
    case 'deleteContentBackward':
      return 'Backspace'
    case 'deleteContentForward':
      return 'Delete'
    case 'insertLineBreak':
    case 'insertParagraph':
      return 'Enter'
    default:
      return null
  }
}

export function useRemoteBrowserTouchKeyboard(send: SendRemoteBrowserKeyboardInput) {
  const proxy = useRef<HTMLTextAreaElement | null>(null)
  const active = useRef(false)
  const sendRef = useRef(send)
  const composing = useRef(false)
  const lastKeyDown = useRef<string | null>(null)
  const suppressedEnter = useRef(false)
  const tap = useRef<{ id: number; x: number; y: number } | null>(null)
  useLayoutEffect(() => {
    sendRef.current = send
  }, [send])

  const beforeInput = useCallback((event: Event) => {
    const field = proxy.current
    if (
      !field ||
      !active.current ||
      !(event instanceof InputEvent) ||
      event.defaultPrevented ||
      field.value !== '' ||
      composing.current ||
      event.isComposing
    ) {
      return
    }
    const key = imeKey(event.inputType)
    if (
      key !== null &&
      (lastKeyDown.current === key ||
        lastKeyDown.current?.endsWith(`+${key}`) ||
        sendRef.current({ key }))
    ) {
      lastKeyDown.current = null
      suppressedEnter.current = key === 'Enter' && !event.cancelable
      event.preventDefault()
    }
  }, [])

  const attach = useCallback(
    (node: HTMLTextAreaElement | null) => {
      proxy.current?.removeEventListener('beforeinput', beforeInput)
      if (node === null) {
        active.current = false
      }
      proxy.current = node
      node?.addEventListener('beforeinput', beforeInput)
    },
    [beforeInput]
  )

  function takeText(field: HTMLTextAreaElement, event: Event): void {
    if (composing.current || (event instanceof InputEvent && event.isComposing)) {
      return
    }
    const text = field.value
    field.value = ''
    const isForwardedEnter =
      suppressedEnter.current &&
      event instanceof InputEvent &&
      imeKey(event.inputType) === 'Enter' &&
      text === '\n'
    suppressedEnter.current = false
    if (text && !isForwardedEnter) {
      send({ text })
    }
  }

  return {
    attach,
    isActive: () => active.current,
    trackDown(event: PointerEvent<HTMLImageElement>) {
      if (event.pointerType === 'touch' || event.pointerType === 'pen') {
        tap.current =
          event.isPrimary && event.button === 0 && tap.current === null
            ? { id: event.pointerId, x: event.clientX, y: event.clientY }
            : null
      } else {
        active.current = false
      }
    },
    trackMove(event: PointerEvent<HTMLImageElement>) {
      const down = tap.current
      if (
        down &&
        down.id === event.pointerId &&
        Math.hypot(down.x - event.clientX, down.y - event.clientY) > TAP_SLOP_PX
      ) {
        tap.current = null
      }
    },
    cancelTap() {
      tap.current = null
    },
    activateOnTap(event: PointerEvent<HTMLImageElement>) {
      const down = tap.current
      if (!down || down.id !== event.pointerId) {
        return
      }
      tap.current = null
      if (Math.hypot(down.x - event.clientX, down.y - event.clientY) <= TAP_SLOP_PX) {
        const field = proxy.current
        if (field && document.activeElement === field) {
          field.blur()
        }
        if (field) {
          field.focus({ preventScroll: true })
          active.current = document.activeElement === field
        }
      }
    },
    proxyHandlers: {
      onKeyDown(
        event: React.KeyboardEvent<HTMLTextAreaElement>,
        handleKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
      ) {
        lastKeyDown.current = null
        suppressedEnter.current = false
        if (
          composing.current ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229 ||
          event.getModifierState('AltGraph')
        ) {
          return
        }
        const key =
          getRemoteBrowserKeyboardShortcut(event) ??
          (event.key.length !== 1 ? getRemoteBrowserKeypressKey(event) : null)
        if (key) {
          handleKeyDown(event)
          if (event.defaultPrevented) {
            lastKeyDown.current = key
          }
        }
      },
      onKeyUp() {
        lastKeyDown.current = null
      },
      onBlur(event: React.FocusEvent<HTMLTextAreaElement>) {
        active.current = false
        composing.current = false
        lastKeyDown.current = null
        suppressedEnter.current = false
        event.currentTarget.value = ''
      },
      onCompositionStart() {
        composing.current = true
      },
      onCompositionEnd(event: React.CompositionEvent<HTMLTextAreaElement>) {
        composing.current = false
        takeText(event.currentTarget, event.nativeEvent)
      },
      onInput(event: React.FormEvent<HTMLTextAreaElement>) {
        takeText(event.currentTarget, event.nativeEvent)
      }
    }
  }
}
