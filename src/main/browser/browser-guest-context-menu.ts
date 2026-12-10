import { screen } from 'electron'
import {
  isInjectedGuestContextMenu,
  readGuestContextMenuTarget
} from './browser-guest-context-menu-target'
import type { BrowserContextMenuRequestedEvent } from '../../shared/browser-guest-events'
import type { ResolveRenderer } from './browser-guest-renderer-target'

export function setupGuestContextMenu(args: {
  browserTabId: string
  guest: Electron.WebContents
  resolveRenderer: ResolveRenderer
  extensionMenu?: (
    renderer: Electron.WebContents,
    params: Electron.ContextMenuParams
  ) => BrowserContextMenuRequestedEvent['extensionMenu']
  clearExtensionMenu?: (renderer: Electron.WebContents) => void
}): () => void {
  const { browserTabId, guest, resolveRenderer } = args
  const handler = (_event: Electron.Event, params: Electron.ContextMenuParams): void => {
    const renderer = resolveRenderer(browserTabId)
    if (!renderer) {
      return
    }
    const target = readGuestContextMenuTarget(guest, params)
    // Why: send both viewport and screen-cursor coords; screen cursor avoids coordinate-space mismatch, guest coords are the fallback.
    const cursor = screen.getCursorScreenPoint()
    const extensionMenu = args.extensionMenu?.(renderer, params)
    renderer.send('browser:context-menu-requested', {
      ...target,
      browserPageId: browserTabId,
      screenX: cursor.x,
      screenY: cursor.y,
      ...(extensionMenu ? { extensionMenu } : {})
    } satisfies BrowserContextMenuRequestedEvent)
  }

  // Why: before-mouse-event fires on every move/scroll; install the dismiss listener only while a menu is open to avoid per-event IPC.
  let dismissHandler: ((_event: Electron.Event, mouse: Electron.MouseInputEvent) => void) | null =
    null

  const removeDismissListener = (): void => {
    if (dismissHandler) {
      try {
        guest.off('before-mouse-event', dismissHandler)
      } catch {
        /* guest may already be destroyed */
      }
      dismissHandler = null
    }
  }

  const contextMenuHandler = (_event: Electron.Event, params: Electron.ContextMenuParams): void => {
    if (isInjectedGuestContextMenu(guest, params)) {
      return
    }
    handler(_event, params)

    removeDismissListener()
    dismissHandler = (_evt: Electron.Event, mouse: Electron.MouseInputEvent): void => {
      if (mouse.type !== 'mouseDown') {
        return
      }
      // Why: a right-click mouseDown precedes a new context-menu event; dismissing here flashes the menu closed then reopens it at 0,0.
      if (mouse.button === 'right') {
        return
      }
      const renderer = resolveRenderer(browserTabId)
      if (renderer) {
        args.clearExtensionMenu?.(renderer)
        renderer.send('browser:context-menu-dismissed', { browserPageId: browserTabId })
      }
      removeDismissListener()
    }
    guest.on('before-mouse-event', dismissHandler)
  }

  guest.on('context-menu', contextMenuHandler)
  const clear = (): void => {
    const renderer = resolveRenderer(browserTabId)
    if (renderer) {
      args.clearExtensionMenu?.(renderer)
    }
  }
  if (args.clearExtensionMenu) {
    guest.on('did-start-navigation', clear)
  }

  return () => {
    try {
      guest.off('context-menu', contextMenuHandler)
      if (args.clearExtensionMenu) {
        guest.off('did-start-navigation', clear)
        clear()
      }
      removeDismissListener()
    } catch {
      // Why: browser tabs can briefly outlive the guest webContents during teardown, so cleanup is best-effort.
    }
  }
}
