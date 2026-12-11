import { ipcMain } from 'electron'
import {
  BROWSER_PASSKEY_FALLBACK_CHANGED_CHANNEL,
  type BrowserPasskeyFallback
} from '../../shared/browser-passkey-request'
import { redactKagiSessionToken } from '../../shared/browser-url'
import { browserManager } from '../browser/browser-manager'
import {
  browserGuestsWithPasskeyRequests,
  cancelBrowserPasskeyFallbackRequest,
  getBrowserPasskeyFallbackRequest,
  setBrowserPasskeyRequestListener
} from '../browser/browser-passkey-requests'
import { isTrustedBrowserMainFrame } from './browser-renderer-trust'

type NoticeTarget = { renderer: Electron.WebContents; browserPageId: string }
const previousTargets = new WeakMap<Electron.WebContents, NoticeTarget>()

function browserUrl(raw: string): URL | null {
  const url = URL.parse(raw)
  return url &&
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    !url.username &&
    !url.password
    ? url
    : null
}

function fallbackUrl(pageUrl: string, origin: string): string | null {
  const page = browserUrl(pageUrl)
  const source = browserUrl(origin)
  if (!source || source.origin === page?.origin) {
    return page ? redactKagiSessionToken(page.href) : null
  }
  return `${source.origin}/`
}

function findRequest(renderer: Electron.WebContents, browserPageId: string) {
  const root = browserManager.getAuthorizedGuest(browserPageId, renderer.id)
  if (!root) {
    return null
  }
  for (const guest of browserGuestsWithPasskeyRequests()) {
    const target = browserManager.getRendererContextForGuest(guest.id)
    if (target?.renderer !== renderer || target.browserPageId !== browserPageId) {
      continue
    }
    const pending = getBrowserPasskeyFallbackRequest(guest.id)
    if (pending) {
      return { root, guest, pending }
    }
  }
  return null
}

export function registerBrowserPasskeyFallbackHandlers(): void {
  setBrowserPasskeyRequestListener((guest) => {
    const previous = previousTargets.get(guest)
    const current = guest.isDestroyed() ? null : browserManager.getRendererContextForGuest(guest.id)
    if (
      previous &&
      (previous.renderer !== current?.renderer ||
        previous.browserPageId !== current.browserPageId) &&
      !previous.renderer.isDestroyed()
    ) {
      previous.renderer.send(BROWSER_PASSKEY_FALLBACK_CHANGED_CHANNEL, previous.browserPageId)
    }
    if (!current || current.renderer.isDestroyed()) {
      previousTargets.delete(guest)
      return
    }
    previousTargets.set(guest, current)
    current.renderer.send(BROWSER_PASSKEY_FALLBACK_CHANGED_CHANNEL, current.browserPageId)
  })
  ipcMain.removeHandler('browser:getPasskeyFallback')
  ipcMain.removeHandler('browser:cancelPasskeyFallback')
  ipcMain.handle(
    'browser:getPasskeyFallback',
    (event, browserPageId: unknown): BrowserPasskeyFallback | null => {
      if (!isTrustedBrowserMainFrame(event) || typeof browserPageId !== 'string') {
        return null
      }
      const request = findRequest(event.sender, browserPageId)
      return request
        ? {
            requestId: request.pending.requestId,
            browserUrl: fallbackUrl(request.root.getURL(), request.pending.origin)
          }
        : null
    }
  )
  ipcMain.handle(
    'browser:cancelPasskeyFallback',
    (event, browserPageId: unknown, requestId: unknown) => {
      if (
        !isTrustedBrowserMainFrame(event) ||
        typeof browserPageId !== 'string' ||
        typeof requestId !== 'string'
      ) {
        return false
      }
      const request = findRequest(event.sender, browserPageId)
      return Boolean(
        request &&
        request.pending.requestId === requestId &&
        cancelBrowserPasskeyFallbackRequest(request.guest.id, requestId)
      )
    }
  )
}
