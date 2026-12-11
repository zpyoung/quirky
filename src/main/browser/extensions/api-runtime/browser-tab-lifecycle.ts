import { randomUUID } from 'node:crypto'
import { BrowserWindow, webContents, type Session, type WebContents } from 'electron'
import { QUIRKY_BROWSER_BLANK_URL } from '../../../../shared/constants'
import { waitForTabRegistration } from '../../../ipc/browser-tab-registration-wait'
import { createBrowserTabInRenderer } from '../../../runtime/browser/browser-tab-renderer-create'
import { closeBrowserTabInRenderer } from '../../../runtime/browser/browser-tab-renderer-close'
import { browserManager } from '../../browser-manager'
import { TabOperationError, type BrowserTabLifecycle } from './tab-operations'
import { extensionTabIdForPage, forgetExtensionTabPage } from './extension-tab-identities'
import { browserTabLayoutActions } from './browser-tab-layout-actions'

export function registeredExtensionPage(guest: WebContents, session: Session): string | null {
  if (guest.isDestroyed() || guest.session !== session || guest.getType() !== 'webview') {
    return null
  }
  const pageId = browserManager.getTabIdForWebContentsId(guest.id)
  if (!pageId || browserManager.getGuestWebContentsId(pageId) !== guest.id) {
    return null
  }
  const host = guest.hostWebContents
  const context = browserManager.getRendererContextForGuest(guest.id)
  return host && !host.isDestroyed() && context?.renderer === host ? pageId : null
}

export function browserTabLifecycle(
  session: Session,
  profileId: string,
  partition: string
): BrowserTabLifecycle {
  return {
    ...browserTabLayoutActions(session, registeredExtensionPage),
    async create(source, url, authorized) {
      const pageId = registeredExtensionPage(source, session)
      const host = pageId && source.hostWebContents
      const window = host ? BrowserWindow.fromWebContents(host) : null
      const worktreeId = pageId ? browserManager.getWorktreeIdForTab(pageId) : undefined
      if (
        !authorized() ||
        !window ||
        window.isDestroyed() ||
        !worktreeId ||
        !pageId ||
        browserManager.getSessionProfileIdForTab(pageId) !== profileId
      ) {
        throw new TabOperationError('Browser tab is no longer available')
      }
      const createdId = randomUUID()
      // The renderer may re-resolve a route. Never deliver the extension's URL until the guest
      // has registered in the original Session and host window.
      const { browserPageId } = await createBrowserTabInRenderer(
        { getAuthoritativeWindow: () => window },
        'about:blank',
        worktreeId,
        profileId,
        partition,
        false,
        createdId
      )
      if (browserPageId !== createdId) {
        throw new TabOperationError('Browser tab registration changed')
      }
      await waitForTabRegistration(createdId)
      const id = browserManager.getGuestWebContentsId(createdId)
      const guest = id === null ? undefined : webContents.fromId(id)
      if (
        !authorized() ||
        !guest ||
        registeredExtensionPage(guest, session) !== createdId ||
        guest.hostWebContents !== host
      ) {
        throw new TabOperationError('Browser tab registration changed')
      }
      if (url !== QUIRKY_BROWSER_BLANK_URL) {
        void guest.loadURL(url).catch(() => {})
      }
      return extensionTabIdForPage(session, createdId, guest.id)
    },
    async remove(guest, authorized) {
      const pageId = registeredExtensionPage(guest, session)
      const host = pageId && guest.hostWebContents
      if (!authorized() || !pageId || !host) {
        throw new TabOperationError('Browser tab is no longer available')
      }
      await closeBrowserTabInRenderer(host, {
        tabId: pageId,
        worktreeId: browserManager.getWorktreeIdForTab(pageId),
        expectedGuestId: guest.id
      })
      forgetExtensionTabPage(session, pageId)
    }
  }
}
