import { keybindingMatchesAction, type KeybindingOverrides } from '../../shared/keybindings'
import { browserDomNavDirectionFromKey } from '../../shared/browser-dom-navigation'
import {
  browserGuestToolKeyFromEvent,
  isBrowserGrabActionKey,
  isBrowserGuestToolKey,
  type BrowserGrabActionShortcutArgs
} from '../../shared/browser-grab-types'
import { isAgentInjectingInput } from './agent-input-injection'
import type { ResolveRenderer } from './browser-guest-renderer-target'

const PAGE_CLIPBOARD_AVAILABLE = `(() => {
  let active = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      active?.isContentEditable ||
      active?.tagName === 'SELECT' ||
      active?.tagName === 'IFRAME') return false;
  const selection = window.getSelection();
  return !(selection?.type === 'Range' && selection.toString().trim());
})()`

// Why: a focused guest never surfaces Cmd/Ctrl+C to the renderer; forward only when it wouldn't do a normal copy (no editable focus, no selection).
export function setupGrabShortcutForwarding(args: {
  browserTabId: string
  guest: Electron.WebContents
  resolveRenderer: ResolveRenderer
  palettePickerActive: () => boolean
  getKeybindings?: () => KeybindingOverrides | undefined
}): () => void {
  const { browserTabId, guest, resolveRenderer, palettePickerActive, getKeybindings } = args
  const handler = (event: Electron.Event, input: Electron.Input): void => {
    // Why: agent-injected keys must not run Quirky shortcuts or grab actions (#20595).
    if (isAgentInjectingInput(guest)) {
      return
    }
    if (input.type !== 'keyDown' || palettePickerActive()) {
      return
    }

    if (
      // Why: the renderer toggles the picker per message, so a held chord would flicker it.
      input.isAutoRepeat ||
      !keybindingMatchesAction('browser.grabElement', input, process.platform, getKeybindings?.())
    ) {
      return
    }

    void guest
      .executeJavaScript(PAGE_CLIPBOARD_AVAILABLE)
      .then((shouldToggle) => {
        if (!shouldToggle || palettePickerActive()) {
          return
        }
        event.preventDefault()
        const renderer = resolveRenderer(browserTabId)
        if (!renderer) {
          return
        }
        renderer.send('browser:grabModeToggle', browserTabId, 'copy')
      })
      .catch(() => {
        // Why: shortcut forwarding is best-effort — guest teardown or a transient executeJavaScript failure must not break normal copy.
      })
  }

  guest.on('before-input-event', handler)
  return () => {
    try {
      guest.off('before-input-event', handler)
    } catch {
      // Why: browser tabs can briefly outlive the guest webContents during teardown, so cleanup is best-effort.
    }
  }
}

export type GrabActionKey = BrowserGrabActionShortcutArgs['key']

export function setupGrabActionForwarding({
  guest,
  paletteKeys,
  send,
  confirm
}: {
  guest: Electron.WebContents
  paletteKeys: boolean
  send: (key: GrabActionKey) => void
  confirm: (additive: boolean) => boolean
}): () => void {
  let altHeld = false
  let stopped = false
  const releaseAlt = (): void => {
    if (altHeld) {
      altHeld = false
      send('alt-up')
    }
  }
  const onInput = (event: Electron.Event, input: Electron.Input): void => {
    if (isAgentInjectingInput(guest)) {
      return
    }
    if (paletteKeys && input.key === 'Alt') {
      if (input.type === 'keyUp') {
        releaseAlt()
      } else if (input.type === 'keyDown' && !altHeld && !input.meta && !input.control) {
        altHeld = true
        send('alt-down')
      }
      return
    }
    if (input.type !== 'keyDown' || input.alt || input.isComposing) {
      return
    }

    const key = browserGuestToolKeyFromEvent(input)
    if (
      paletteKeys &&
      input.meta &&
      !input.control &&
      !input.shift &&
      (key === 'c' || key === 'x')
    ) {
      if (input.isAutoRepeat) {
        return
      }
      // Native editing and a page text selection take priority over Grab's clipboard actions.
      void guest
        .executeJavaScript(PAGE_CLIPBOARD_AVAILABLE)
        .then((available) => {
          if (!stopped && available === true) {
            event.preventDefault()
            send(key === 'c' ? 'c' : 'cut')
          }
        })
        .catch(() => {})
      return
    }
    if (
      paletteKeys &&
      input.key === 'Enter' &&
      confirm(input.shift || input.meta || input.control)
    ) {
      event.preventDefault()
      return
    }
    if (input.meta || input.control || input.shift) {
      return
    }

    const direction = paletteKeys ? browserDomNavDirectionFromKey(input.key) : undefined
    if (direction) {
      event.preventDefault()
      send(direction)
    } else if (isBrowserGuestToolKey(key) && (paletteKeys || isBrowserGrabActionKey(key))) {
      event.preventDefault()
      if (!input.isAutoRepeat) {
        send(key)
      }
    }
  }
  guest.on('before-input-event', onInput)
  guest.on('blur', releaseAlt)
  return () => {
    stopped = true
    guest.off('before-input-event', onInput)
    guest.off('blur', releaseAlt)
    releaseAlt()
  }
}
