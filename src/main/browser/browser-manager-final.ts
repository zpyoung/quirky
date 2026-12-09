import { QUIRKY_BROWSER_BLANK_URL } from '../../shared/constants'
import { normalizeBrowserNavigationUrl } from '../../shared/browser-url'
import { BrowserManagerEventForwarding } from './browser-manager-event-forwarding'

export abstract class BrowserManagerFinal extends BrowserManagerEventForwarding {
  protected openLinkInQuirkyTab(
    browserTabId: string,
    rawUrl: string,
    activate?: boolean,
    pairedDeviceId?: string
  ): boolean {
    const normalizedUrl = normalizeBrowserNavigationUrl(rawUrl)
    if (!normalizedUrl || normalizedUrl === QUIRKY_BROWSER_BLANK_URL) {
      return false
    }
    const guestId = this.webContentsIdByTabId.get(browserTabId)
    if (guestId !== undefined && this.offscreenGuestIds.has(guestId)) {
      const worktreeId = this.worktreeIdByTabId.get(browserTabId)
      const actions = this.offscreenTabActions
      if (!worktreeId || !actions) {
        return false
      }
      actions.open({
        worktreeId,
        profileId: this.sessionProfileIdByPageId.get(browserTabId) ?? null,
        url: normalizedUrl,
        ...(activate !== false && pairedDeviceId ? { pairedDeviceId } : {})
      })
    } else {
      const renderer = this.resolveRendererForBrowserTab(browserTabId)
      if (!renderer) {
        return false
      }
      renderer.send('browser:open-link-in-quirky-tab', {
        browserPageId: browserTabId,
        url: normalizedUrl,
        ...(activate === false ? { activate: false } : {})
      })
    }
    this.pageEvents.emit(browserTabId, { kind: 'tab', url: normalizedUrl })
    return true
  }
}
