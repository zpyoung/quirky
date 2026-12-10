import { resolveRendererWebContents } from './browser-guest-renderer-target'
import { setupGuestContextMenu } from './browser-guest-context-menu'
import { setupGrabShortcutForwarding } from './browser-guest-grab-shortcuts'
import { setupGuestMouseWheelZoomForwarding } from './browser-guest-wheel-zoom'
import { setupGuestShortcutForwarding } from './browser-guest-shortcut-forwarding'
import { setupGuestTargetUrlForwarding } from './browser-guest-target-url'
import {
  canHistorySwipeNavigate,
  routeHistorySwipe,
  trackHistorySwipe
} from './history-swipe-tracking'
import { isAgentInjectingInput } from './agent-input-injection'
import { BrowserManagerGrab } from './browser-manager-grab'
import {
  buildExtensionGuestMenu,
  clearExtensionGuestMenu,
  routeExtensionGuestShortcut
} from './extensions/browser-extension-browser-input'

export abstract class BrowserManagerBindings extends BrowserManagerGrab {
  protected setupContextMenu(browserTabId: string, guest: Electron.WebContents): void {
    this.contextMenuCleanupByTabId.set(
      browserTabId,
      setupGuestContextMenu({
        browserTabId,
        guest,
        resolveRenderer: (tabId) => this.resolveRendererForBrowserTab(tabId),
        extensionMenu: (host, params) => buildExtensionGuestMenu(host, guest, params),
        clearExtensionMenu: (host) => clearExtensionGuestMenu(host, guest)
      })
    )
  }

  // Why: forward grab's Cmd/Ctrl+C from a focused guest only when no edit field/selection is active, so native copy still works.
  protected setupGrabShortcut(browserTabId: string, guest: Electron.WebContents): void {
    const previousCleanup = this.grabShortcutCleanupByTabId.get(browserTabId)
    if (previousCleanup) {
      previousCleanup()
      this.grabShortcutCleanupByTabId.delete(browserTabId)
    }

    this.grabShortcutCleanupByTabId.set(
      browserTabId,
      setupGrabShortcutForwarding({
        browserTabId,
        guest,
        resolveRenderer: (tabId) =>
          resolveRendererWebContents(this.rendererWebContentsIdByTabId, tabId),
        palettePickerActive: () => this.hasGrabPalette(browserTabId, guest),
        getKeybindings: () => this.settingsResolver?.().keybindings
      })
    )
  }

  // Why: a focused webview guest is a separate process, so its key events never reach the renderer; intercept and forward app shortcuts.
  protected setupShortcutForwarding(browserTabId: string, guest: Electron.WebContents): void {
    const previousCleanup = this.shortcutForwardingCleanupByTabId.get(browserTabId)
    if (previousCleanup) {
      previousCleanup()
      this.shortcutForwardingCleanupByTabId.delete(browserTabId)
    }

    const resolveRenderer = (tabId: string): Electron.WebContents | null =>
      resolveRendererWebContents(this.rendererWebContentsIdByTabId, tabId)
    const cleanupShortcuts = setupGuestShortcutForwarding({
      browserTabId,
      guest,
      resolveRenderer,
      shouldForwardDictationShortcut: () => this.shouldForwardDictationShortcut?.() ?? false,
      extensionShortcut: (input, keybindings) => {
        const host = resolveRenderer(browserTabId)
        return (
          host !== null &&
          routeExtensionGuestShortcut(host, guest, browserTabId, input, keybindings)
        )
      },
      isMobileEmulatorEnabled: () => this.settingsResolver?.().mobileEmulatorEnabled !== false,
      getKeybindings: () => this.settingsResolver?.().keybindings,
      resolveWorktreeId: (tabId) => this.worktreeIdByTabId.get(tabId) ?? null,
      resolveWorkspaceId: (tabId) => this.workspaceIdByPageId.get(tabId) ?? null
    })
    const cleanupHistorySwipe = trackHistorySwipe({
      contents: guest,
      isSuppressed: () =>
        isAgentInjectingInput(guest) || this.isViewportPresetActive(browserTabId, guest.id),
      canNavigate: (direction) =>
        canHistorySwipeNavigate(resolveRenderer(browserTabId), direction, {
          guest,
          browserPageId: browserTabId
        }),
      onUpdate: (update) =>
        routeHistorySwipe(resolveRenderer(browserTabId), update, {
          guest,
          browserPageId: browserTabId
        })
    })
    this.shortcutForwardingCleanupByTabId.set(browserTabId, () => {
      cleanupShortcuts()
      cleanupHistorySwipe()
    })
  }

  protected setupMouseWheelZoomForwarding(browserTabId: string, guest: Electron.WebContents): void {
    const previousCleanup = this.mouseWheelZoomCleanupByTabId.get(browserTabId)
    if (previousCleanup) {
      previousCleanup()
      this.mouseWheelZoomCleanupByTabId.delete(browserTabId)
    }

    this.mouseWheelZoomCleanupByTabId.set(
      browserTabId,
      setupGuestMouseWheelZoomForwarding({
        browserTabId,
        guest,
        resolveRenderer: (tabId) =>
          resolveRendererWebContents(this.rendererWebContentsIdByTabId, tabId),
        isViewportPresetActive: () => this.isViewportPresetActive(browserTabId, guest.id),
        canViewportScroll: (mouse) => this.canViewportScroll(browserTabId, mouse),
        onViewportWheelConsumed: (deltaX, deltaY) =>
          this.recordViewportScrollDelta(browserTabId, deltaX, deltaY)
      })
    )
  }

  protected setupTargetUrlForwarding(browserTabId: string, guest: Electron.WebContents): void {
    this.targetUrlCleanupByTabId.get(browserTabId)?.()
    this.targetUrlCleanupByTabId.set(
      browserTabId,
      setupGuestTargetUrlForwarding({
        browserTabId,
        guest,
        resolveRenderer: (tabId) => this.resolveRendererForBrowserTab(tabId)
      })
    )
  }
}
