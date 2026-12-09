import { randomUUID } from 'node:crypto'
import { app, type Session, type WebContents, type WebFrameMain } from 'electron'
import {
  BROWSER_EXTENSION_ACTION_CHANNEL,
  BROWSER_EXTENSION_SURFACE_CLOSED_CHANNEL,
  extensionDocumentOrigin,
  type BrowserExtensionSurface
} from '../../../shared/browser-extension-surfaces'
import { dispatchExtensionAction } from './api-runtime/action-api'
import type { ExtensionTabSnapshot } from './api-runtime/tabs-api'
import type { SidePanelDocument } from './api-runtime/side-panel-api'
import type { ExtensionProtocolSession } from './api-runtime/worker-api-host'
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
  extensionPath: string
  host: WebContents
  page: WebContents
  panel?: { scope: SidePanelDocument['scope']; windowId: number }
  isTargetCurrent?: () => boolean
  onResult?: (opened: boolean) => void
  timer?: NodeJS.Timeout
  attached?: WebContents
  admitted: boolean
  close: () => void
}

const grants = new Map<string, Grant>()
const creatingGuests = new WeakMap<WebContents, Grant>()
const attachedGuests = new WeakMap<WebContents, Grant>()

function currentExtension(grant: Grant): Electron.Extension | null {
  const extension = grant.session.extensions.getExtension(grant.extensionId)
  return !grant.host.isDestroyed() &&
    !grant.page.isDestroyed() &&
    grant.page.session === grant.session &&
    extension?.path === grant.extensionPath &&
    (grant.isTargetCurrent?.() ?? true)
    ? extension
    : null
}

function getBrowserExtensionSurfaceCaller(
  guest: WebContents,
  frame: WebFrameMain | null
): Electron.Extension | null {
  const grant = attachedGuests.get(guest)
  if (
    !grant ||
    grant.attached !== guest ||
    guest.isDestroyed() ||
    guest.session !== grant.session ||
    guest.hostWebContents !== grant.host ||
    !frame ||
    frame !== guest.mainFrame ||
    frame.origin !== `chrome-extension://${grant.extensionId}` ||
    extensionDocumentOrigin(frame.url) !== frame.origin
  ) {
    return null
  }
  return currentExtension(grant)
}

/** The renderer echoes a one-shot attach URL; Chromium loads the original extension URL. */
export function grantBrowserExtensionSurface(input: {
  host: WebContents
  page: WebContents
  partition: string
  extension: Electron.Extension
  url: string
  panel?: Grant['panel']
  isTargetCurrent?: () => boolean
  onResult?: (opened: boolean) => void
}): BrowserExtensionSurface {
  const { host, page, partition, extension, url, panel, isTargetCurrent, onResult } = input
  const extensionId = extension.id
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
  const grant: Grant = {
    host,
    page,
    partition,
    extensionId,
    extensionPath: extension.path,
    url,
    session,
    attachUrl,
    panel,
    isTargetCurrent,
    onResult,
    admitted: false,
    close
  }
  function close(): void {
    if (!grants.delete(token)) {
      return
    }
    clearTimeout(grant.timer)
    grant.onResult?.(false)
    grant.onResult = undefined
    host.off('destroyed', close)
    page.off('destroyed', close)
    session.extensions.off('extension-unloaded', onUnload)
    const attached = grant.attached
    grant.attached = undefined
    if (attached) {
      attachedGuests.delete(attached)
    }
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

export function closeBrowserExtensionPanels(input: {
  session: ExtensionProtocolSession
  extension: Electron.Extension
  windowId?: number
  page?: WebContents
  scope?: SidePanelDocument['scope']
  onlyStale?: boolean
  toggle?: boolean
}): boolean {
  let globalOnTab = false
  let closed = false
  for (const grant of grants.values()) {
    if (
      !grant.panel ||
      grant.session !== input.session ||
      grant.extensionId !== input.extension.id ||
      grant.extensionPath !== input.extension.path ||
      (input.windowId !== undefined && grant.panel.windowId !== input.windowId) ||
      (input.page && grant.page !== input.page)
    ) {
      continue
    }
    if (input.onlyStale && currentExtension(grant)) {
      continue
    }
    if (!input.scope || grant.panel.scope === input.scope) {
      grant.close()
      closed = true
    } else if (input.scope === 'tab') {
      globalOnTab = true
    }
  }
  return closed || (!input.toggle && !globalOnTab)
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
    !currentExtension(grant)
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

export function attachBrowserExtensionSurface(
  guest: WebContents,
  readTabs: (session: Session) => ExtensionTabSnapshot
): boolean {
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
    guest.session !== grant.session ||
    !currentExtension(grant)
  ) {
    guest.close({ waitForBeforeUnload: false })
    return true
  }
  if (!grant.onResult) {
    clearTimeout(grant.timer)
    grant.timer = undefined
  }
  grant.attached = guest
  attachedGuests.set(guest, grant)
  guest.once('destroyed', grant.close)
  if (
    isBrowserRoutePartition(grant.partition) &&
    !enforceBrowserRouteWebRtcPolicy(guest, grant.close)
  ) {
    return true
  }
  guest.ipc.handle(BROWSER_EXTENSION_ACTION_CHANNEL, (event, raw: unknown) => {
    const extension =
      event.sender === guest && getBrowserExtensionSurfaceCaller(guest, event.senderFrame ?? null)
    if (!extension) {
      return { ok: false, error: 'Extension action capability is unavailable' }
    }
    return dispatchExtensionAction(grant.session, extension, raw, () =>
      readTabs(grant.session)
    ).catch(() => ({ ok: false, error: 'Extension action call failed' }))
  })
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
  void guest
    .loadURL(grant.url)
    .then(() => {
      if (!grant.onResult) {
        return
      }
      if (!getBrowserExtensionSurfaceCaller(guest, guest.mainFrame)) {
        grant.close()
        return
      }
      clearTimeout(grant.timer)
      grant.timer = undefined
      grant.onResult(true)
      grant.onResult = undefined
    })
    .catch(grant.close)
  return true
}
