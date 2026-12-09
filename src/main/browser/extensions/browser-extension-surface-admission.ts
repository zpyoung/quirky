import { randomUUID } from 'node:crypto'
import { app, type Session, type WebContents } from 'electron'
import {
  BROWSER_EXTENSION_SURFACE_CLOSED_CHANNEL,
  extensionDocumentOrigin,
  type BrowserExtensionSurface
} from '../../../shared/browser-extension-surfaces'
import { isBrowserRoutePartition } from '../browser-route-identity'
import { enforceBrowserRouteWebRtcPolicy } from '../browser-route-webrtc-policy'

const SURFACE_PARAMETER = '__quirky_extension_surface'
const ATTACH_TIMEOUT_MS = 5_000

type Grant = {
  session: Session
  url: string
  attachUrl: string
  partition: string
  extensionId: string
  host: WebContents
  page: WebContents
  timer?: NodeJS.Timeout
  attached?: WebContents
  admitted: boolean
  close: () => void
}

const grants = new Map<string, Grant>()
const creatingGuests = new WeakMap<WebContents, Grant>()

/** The renderer echoes a one-shot attach URL; Chromium loads the original manifest URL. */
export function grantBrowserExtensionSurface(input: {
  host: WebContents
  page: WebContents
  partition: string
  extensionId: string
  url: string
}): BrowserExtensionSurface {
  const { host, page, partition, extensionId, url } = input
  const session = page.session
  const token = randomUUID()
  const target = new URL(url)
  target.searchParams.set(SURFACE_PARAMETER, token)
  const attachUrl = target.href
  const onUnload = (_event: Electron.Event, extension: Electron.Extension): void => {
    if (extension.id === extensionId) {
      close()
    }
  }
  const grant: Grant = { ...input, session, attachUrl, admitted: false, close }
  function close(): void {
    if (!grants.delete(token)) {
      return
    }
    clearTimeout(grant.timer)
    host.off('destroyed', close)
    page.off('destroyed', close)
    session.extensions.off('extension-unloaded', onUnload)
    const attached = grant.attached
    grant.attached = undefined
    if (attached && !attached.isDestroyed()) {
      attached.off('destroyed', close)
      attached.close({ waitForBeforeUnload: false })
    }
    if (!host.isDestroyed()) {
      host.send(BROWSER_EXTENSION_SURFACE_CLOSED_CHANNEL, token)
    }
  }
  grant.timer = setTimeout(close, ATTACH_TIMEOUT_MS)
  grant.timer.unref()
  grants.set(token, grant)
  host.once('destroyed', close)
  page.once('destroyed', close)
  session.extensions.on('extension-unloaded', onUnload)
  return { url: attachUrl, partition, token }
}

export function closeBrowserExtensionSurface(host: WebContents, token: string): void {
  const grant = grants.get(token)
  if (grant?.host === host) {
    grant.close()
  }
}

export function claimBrowserExtensionSurface(input: {
  host: WebContents
  partition: string
  url: string
}): boolean {
  if (!extensionDocumentOrigin(input.url)) {
    return false
  }
  const token = new URL(input.url).searchParams.get(SURFACE_PARAMETER)
  const grant = token ? grants.get(token) : undefined
  if (
    !grant ||
    grant.admitted ||
    grant.host !== input.host ||
    grant.partition !== input.partition ||
    grant.attachUrl !== input.url ||
    grant.page.isDestroyed() ||
    !grant.session.extensions.getExtension(grant.extensionId)
  ) {
    return false
  }
  grant.admitted = true
  // Electron synchronously creates the guest after will-attach-webview. Never claim a later one.
  const claim = (_event: Electron.Event, contents: WebContents): void => {
    if (contents.getType() === 'webview' && contents.session === grant.session) {
      app.off('web-contents-created', claim)
      creatingGuests.set(contents, grant)
    }
  }
  app.on('web-contents-created', claim)
  queueMicrotask(() => app.off('web-contents-created', claim))
  return true
}

export function attachBrowserExtensionSurface(guest: WebContents): boolean {
  const grant = creatingGuests.get(guest)
  if (!grant) {
    return false
  }
  creatingGuests.delete(guest)
  const token = new URL(grant.attachUrl).searchParams.get(SURFACE_PARAMETER)
  if (
    !token ||
    grants.get(token) !== grant ||
    guest.hostWebContents !== grant.host ||
    guest.session !== grant.session
  ) {
    guest.close({ waitForBeforeUnload: false })
    return true
  }
  clearTimeout(grant.timer)
  grant.timer = undefined
  grant.attached = guest
  guest.once('destroyed', grant.close)
  if (
    isBrowserRoutePartition(grant.partition) &&
    !enforceBrowserRouteWebRtcPolicy(guest, grant.close)
  ) {
    return true
  }
  guest.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') {
      return
    }
    const key = input.key.toLowerCase()
    if (key === 'escape') {
      event.preventDefault()
      grant.close()
    } else if (input.meta && !input.alt && !input.control && !input.shift) {
      switch (key) {
        case 'v':
          event.preventDefault()
          guest.paste()
          break
        case 'c':
          event.preventDefault()
          guest.copy()
          break
        case 'a':
          event.preventDefault()
          guest.selectAll()
          break
      }
    }
  })
  const origin = `chrome-extension://${grant.extensionId}`
  const guard = (event: Electron.Event, url: string): void => {
    if (extensionDocumentOrigin(url) !== origin) {
      event.preventDefault()
    }
  }
  guest.on('will-navigate', guard)
  guest.on('will-redirect', (event, url, _inPlace, isMainFrame) => {
    if (isMainFrame) {
      guard(event, url)
    }
  })
  guest.setWindowOpenHandler(() => ({ action: 'deny' }))
  void guest.loadURL(grant.url).catch(grant.close)
  return true
}
