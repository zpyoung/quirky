import type { Terminal } from '@xterm/xterm'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { installGuardedLinkProviderRegistration } from '@/lib/pane-manager/terminal-link-provider-guard'
import { TERMINAL_HTTP_URL_REGEX } from '@/components/terminal-pane/terminal-http-url-extraction'
import { isTerminalHttpLinkActivation } from '@/components/terminal-pane/terminal-http-link-activation'

/**
 * Makes URLs in the preview clickable under the same Mod+click gesture a pane
 * uses. Links always open in the system browser: Quirky's in-app browser routing
 * is workspace-scoped, and the pop-out window hosts no browser pane.
 */
export function installPreviewTerminalLinks(terminal: Terminal): void {
  // Why: a link provider throwing inside provideLinks (xterm's LinkComputer
  // raises RangeError on pathological wrapped lines) escapes to window.onerror
  // and kills the renderer — guard before any provider registers.
  installGuardedLinkProviderRegistration(terminal)
  const activate = (event: MouseEvent, uri: string): void => {
    if (!isTerminalHttpLinkActivation(event)) {
      return
    }
    event.preventDefault()
    void window.api.shell.openUrl(uri).catch(() => undefined)
    terminal.clearSelection()
  }
  // the preview has no pane tooltip; the native title still shows the destination before a Mod+click
  const hover = (_event: MouseEvent, uri: string): void => {
    terminal.element?.setAttribute('title', uri)
  }
  const leave = (): void => {
    terminal.element?.removeAttribute('title')
  }
  terminal.loadAddon(
    new WebLinksAddon(activate, { hover, leave, urlRegex: TERMINAL_HTTP_URL_REGEX })
  )
  // without a linkHandler xterm's OSC 8 default confirm()s and window.open()s, which Electron blocks
  terminal.options.linkHandler = { activate, hover, leave }
}
