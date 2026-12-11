import {
  BROWSING_GUEST_POLICY,
  type BrowserGuestPolicy,
  type PopupOwnerContext
} from './browser-manager-types'
import { BrowserManagerGuestCleanup } from './browser-manager-guest-cleanup'
import { allowPageUnload } from './browser-guest-unload-policy'
import {
  installDocPreviewGuestPolicy,
  readDocPreviewGuestBoundPageId
} from './doc-preview-guest-policy'
import { setupGuestShortcutForwarding } from './browser-guest-shortcut-forwarding'
import { forwardGuestMousePress } from './browser-guest-mouse-press'
import { trackBrowserGuestEdits } from './browser-guest-edit-state'
import { retireBrowserFileDocumentPermissions } from './browser-file-document-permissions'
import { installGuestDevToolsCloseShortcut } from './browser-guest-devtools-close-shortcut'
import { setupGuestEscapeForwarding } from './browser-guest-escape-forwarding'
import { installBrowserNavigationStallWatchdog } from './browser-navigation-stall-watchdog'

export abstract class BrowserManagerGuestPolicy extends BrowserManagerGuestCleanup {
  attachGuestPolicies(
    guest: Electron.WebContents,
    inheritedOwnerContext: PopupOwnerContext | null = null,
    policy: BrowserGuestPolicy = BROWSING_GUEST_POLICY
  ): void {
    if (this.policyAttachedGuestIds.has(guest.id)) {
      return
    }
    this.policyAttachedGuestIds.add(guest.id)
    // Why one door with a profile rather than a second installer beside it: whether a guest was
    // policy-attached at all is what registration and teardown both key on, so a guest that took
    // another path into the app is invisible to both.
    if (policy.profile === 'workspace-doc') {
      this.attachWorkspaceDocGuestPolicies(guest, policy.host)
      return
    }
    if (inheritedOwnerContext) {
      this.popupOwnerContextByGuestId.set(guest.id, inheritedOwnerContext)
    }
    const disposeDetachTracking = this.trackDebuggerDetachForCdpOverrides(guest)
    const disposePopupPolicy = this.installGuestPopupPolicy(guest)
    const disposeNavigationPolicy = this.installGuestNavigationPolicy(guest)
    const disposeStallWatchdog = installBrowserNavigationStallWatchdog(guest, (stall) => {
      const mappedPageId = this.tabIdByWebContentsId.get(guest.id)
      if (!stall) {
        this.pendingLoadStallsByGuestId.delete(guest.id)
        // Cleanup unmaps a replaced guest before disposing it, so the clear goes to the page that saw the stall.
        const stalledPageId = this.loadStallPageIdByGuestId.get(guest.id) ?? mappedPageId
        this.loadStallPageIdByGuestId.delete(guest.id)
        if (stalledPageId) {
          this.sendLoadStall(stalledPageId, guest.id, null)
        }
      } else if (mappedPageId) {
        this.loadStallPageIdByGuestId.set(guest.id, mappedPageId)
        this.sendLoadStall(mappedPageId, guest.id, stall)
      } else {
        // Registration replays it, like a load failure that precedes it.
        this.pendingLoadStallsByGuestId.set(guest.id, stall)
      }
    })
    const forwardAudioState = (
      event: Electron.Event<Electron.WebContentsAudioStateChangedEventParams>
    ): void => {
      const browserPageId = this.tabIdByWebContentsId.get(guest.id)
      if (browserPageId) {
        this.notifyAudioStateChanged(browserPageId, event.audible)
        this.notifyBrowserGuestStateChanged(guest.id)
      }
    }
    guest.on('audio-state-changed', forwardAudioState)
    const disposeEditTracking = trackBrowserGuestEdits(guest)
    const disposeDevToolsCloseShortcut = installGuestDevToolsCloseShortcut({
      guest,
      getKeybindings: () => this.settingsResolver?.().keybindings,
      closeDevTools: () => this.closeGuestDevTools(guest)
    })
    const disposeEscapeForwarding = setupGuestEscapeForwarding({
      guest,
      resolveTarget: () => {
        const browserPageId = this.tabIdByWebContentsId.get(guest.id)
        const renderer = browserPageId ? this.resolveRendererForBrowserTab(browserPageId) : null
        return browserPageId && renderer ? { browserPageId, renderer } : null
      }
    })

    // Why: store cleanup so unregisterGuest can drop these listeners on teardown and let the WebContents wrapper GC.
    this.policyCleanupByGuestId.set(guest.id, () => {
      disposeDetachTracking()
      disposePopupPolicy()
      disposeNavigationPolicy()
      disposeStallWatchdog()
      disposeDevToolsCloseShortcut()
      disposeEscapeForwarding()
      disposeEditTracking()
      retireBrowserFileDocumentPermissions(guest)
      if (!guest.isDestroyed()) {
        guest.off('audio-state-changed', forwardAudioState)
      }
      // A docked host outliving its guest would stay painted over the pane.
      void this.devToolsDock.close(guest.id)
    })
  }

  protected notifyAudioStateChanged(browserPageId: string, audible: boolean): void {
    this.resolveRendererForBrowserTab(browserPageId)?.send('browser:audio-state-changed', {
      browserPageId,
      audible
    })
  }

  /** Closes the page's DevTools wherever they are: docked in the pane or in their own window. */
  protected closeGuestDevTools(guest: Electron.WebContents): void {
    const docked = this.devToolsDock.isDocked(guest.id)
    void this.devToolsDock.close(guest.id)
    if (!docked && !guest.isDestroyed()) {
      guest.closeDevTools()
    }
  }

  /**
   * A workspace document is not the web: no popups, no link routing, no auth-identity tracking, and no
   * navigation bookkeeping for chrome it does not have. What it does share with a browsing guest is
   * this method's teardown, so a retired preview drops its listeners on the same path.
   */
  protected attachWorkspaceDocGuestPolicies(
    guest: Electron.WebContents,
    host: Electron.WebContents
  ): void {
    const disposeDocPolicy = installDocPreviewGuestPolicy(guest, host)
    const resolveHost = (): Electron.WebContents | null => (host.isDestroyed() ? null : host)
    // Why: a focused preview swallows keys, so Quirky's window shortcuts (Ctrl+Tab, close tab) are
    // forwarded to its own host as for plugin frames; browser-page chords stay with the document.
    const disposeShortcutForwarding = setupGuestShortcutForwarding({
      browserTabId: `workspace-doc:${guest.id}`,
      guest,
      resolveRenderer: resolveHost,
      getKeybindings: () => this.settingsResolver?.().keybindings,
      browserPage: false
    })
    const disposeEscapeForwarding = setupGuestEscapeForwarding({
      guest,
      resolveTarget: () => {
        const browserPageId = readDocPreviewGuestBoundPageId(guest)
        const renderer = resolveHost()
        return browserPageId && renderer ? { browserPageId, renderer } : null
      }
    })
    // Why: a press in the preview never reaches the host DOM, so its split stays inactive and
    // forwarded shortcuts like Close would act on another split (#22144). Presses only: previews
    // have no history listener for the side buttons a release would send.
    const reportPress = (_event: Electron.Event, mouse: Electron.MouseInputEvent): void => {
      if (mouse.type !== 'mouseDown') {
        return
      }
      const browserPageId = readDocPreviewGuestBoundPageId(guest)
      if (browserPageId) {
        forwardGuestMousePress(guest, browserPageId, resolveHost, mouse)
      }
    }
    guest.on('before-mouse-event', reportPress)
    const handleDestroyed = (): void => {
      this.cleanupGuestPolicyAttachment(guest.id)
    }
    guest.on('destroyed', handleDestroyed)
    guest.on('will-prevent-unload', allowPageUnload)
    this.policyCleanupByGuestId.set(guest.id, () => {
      disposeDocPolicy()
      disposeShortcutForwarding()
      disposeEscapeForwarding()
      try {
        guest.off('destroyed', handleDestroyed)
        guest.off('will-prevent-unload', allowPageUnload)
        guest.off('before-mouse-event', reportPress)
      } catch {
        // guest may already be destroyed
      }
    })
  }
}
