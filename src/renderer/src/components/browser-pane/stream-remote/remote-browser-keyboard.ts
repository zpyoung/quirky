import { isImeOwnedKeyboardEvent } from '@/lib/ime-composition-keyboard-event'
import { getShortcutPlatform } from '@/hooks/useShortcutLabel'

export function remoteBrowserInputMethodOwnsKey(event: KeyboardEvent): boolean {
  const printsCharacter =
    event.key.length === 1 || (event.key.length === 2 && (event.key.codePointAt(0) ?? 0) > 0xffff)
  return (
    isImeOwnedKeyboardEvent(event) ||
    event.key === 'Dead' ||
    (getShortcutPlatform() === 'darwin' &&
      event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      printsCharacter)
  )
}

type RemoteBrowserKeyboardEvent = {
  key: string
  code?: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

const SUPPORTED_CONTROL_KEYS: Record<string, true> = {
  Enter: true,
  Backspace: true,
  Delete: true,
  Tab: true,
  Escape: true,
  ArrowUp: true,
  ArrowDown: true,
  ArrowLeft: true,
  ArrowRight: true,
  Home: true,
  End: true,
  PageUp: true,
  PageDown: true
}

export function getRemoteBrowserKeypressKey(event: RemoteBrowserKeyboardEvent): string | null {
  if (event.key.length === 1) {
    return event.key === ' ' ? 'Space' : event.key
  }
  if (event.metaKey || event.ctrlKey || event.altKey) {
    return null
  }
  return Object.hasOwn(SUPPORTED_CONTROL_KEYS, event.key) ? event.key : null
}

export function getRemoteBrowserKeyboardShortcut(event: RemoteBrowserKeyboardEvent): string | null {
  const modifiers: string[] = []
  if (event.metaKey) {
    modifiers.push('Meta')
  }
  if (event.ctrlKey) {
    modifiers.push('Control')
  }
  if (event.altKey) {
    modifiers.push('Alt')
  }
  const hasShortcutModifier = event.metaKey || event.ctrlKey || event.altKey
  // Why: Ctrl+Shift+R is a browser shortcut, but plain Shift+R should still
  // flow through as printable text for the remote page.
  if (event.shiftKey && (event.key.length !== 1 || hasShortcutModifier)) {
    modifiers.push('Shift')
  }
  if (modifiers.length === 0 || ['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) {
    return null
  }
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
  return `${modifiers.join('+')}+${key}`
}
