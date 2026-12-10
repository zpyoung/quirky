import { getShortcutPlatform } from './shortcut-platform'

// hidden textareas that stand for terminal or emulator focus, not a text field the user edits
export const INPUT_PROXY_SELECTOR = '.xterm-helper-textarea, [data-emulator-keyboard-proxy]'

// Hidden textareas that stand for streamed-page focus, not a text field the user edits.
export const BROWSER_KEYBOARD_PROXY_SELECTOR = '[data-browser-keyboard-proxy]'

// Why: shared across global keyboard listeners (App-level shortcuts and the
// onboarding flow) so an in-progress text edit never gets hijacked by a
// capture-phase keydown handler.
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }

  // Input proxies are editable, but global shortcuts must still work in their terminal or device.
  if (target.matches(`${INPUT_PROXY_SELECTOR}, ${BROWSER_KEYBOARD_PROXY_SELECTOR}`)) {
    return false
  }

  if (target.isContentEditable) {
    return true
  }
  return (
    target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !==
    null
  )
}

export function isSelectAllShortcut(
  event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'>
): boolean {
  if (event.key.toLowerCase() !== 'a' || event.altKey || event.shiftKey) {
    return false
  }
  const platform = getShortcutPlatform()
  return platform === 'darwin'
    ? Boolean(event.metaKey) && !event.ctrlKey
    : Boolean(event.ctrlKey) && !event.metaKey
}
