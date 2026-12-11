import { randomUUID } from 'node:crypto'
import {
  ipcMain,
  type IpcMainEvent,
  type Session,
  type WebContents,
  type WebFrameMain,
  webFrameMain
} from 'electron'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL,
  BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL,
  BROWSER_PASSKEY_REQUEST_PRELOAD_FILE
} from '../../shared/browser-passkey-request'
import type { BrowserPasskeyRequest } from '../../shared/runtime-browser-contracts'
import {
  registerBrowserSessionFramePreload,
  unregisterBrowserSessionFramePreload
} from './browser-session-frame-preloads'

const PRELOAD_ID = 'quirky-browser-passkey-request'
type PendingFrame = { id: string; frame: WebFrameMain }
const guestFrames = new WeakMap<WebContents, Map<number, PendingFrame>>()
const activeGuests = new Map<number, WebContents>()
const pendingNotices = new WeakMap<WebContents, NodeJS.Timeout>()
let onChanged: ((guest: WebContents) => void) | undefined

export function setBrowserPasskeyRequestListener(listener: (guest: WebContents) => void): void {
  onChanged = listener
}

export function notifyBrowserPasskeyRequestChange(guest: WebContents): void {
  if (guestFrames.get(guest)?.size) {
    activeGuests.set(guest.id, guest)
  } else if (!activeGuests.delete(guest.id)) {
    return
  }
  if (!onChanged || pendingNotices.has(guest)) {
    return
  }
  const timer = setTimeout(() => {
    pendingNotices.delete(guest)
    onChanged?.(guest)
  }, 100)
  timer.unref()
  pendingNotices.set(guest, timer)
}

function framesOf(guest: WebContents): Map<number, PendingFrame> {
  const existing = guestFrames.get(guest)
  if (existing) {
    return existing
  }
  const frames = new Map<number, PendingFrame>()
  guestFrames.set(guest, frames)
  // A new document can't inherit the old one's request; a new top document replaces every frame.
  guest.on(
    'did-frame-navigate',
    (_event, _url, _code, _status, isMainFrame, processId, routingId) => {
      if (isMainFrame) {
        frames.clear()
        notifyBrowserPasskeyRequestChange(guest)
        return
      }
      if (frames.size === 0) {
        return
      }
      const navigated = webFrameMain.fromId(processId, routingId)
      if (navigated && frames.delete(navigated.frameTreeNodeId)) {
        notifyBrowserPasskeyRequestChange(guest)
      }
    }
  )
  guest.once('destroyed', () => {
    frames.clear()
    notifyBrowserPasskeyRequestChange(guest)
  })
  return frames
}

// A removed iframe never reports that its request settled.
function pruneRemovedFrames(frames: Map<number, PendingFrame>): void {
  for (const [node, { frame }] of frames) {
    if (frame.isDestroyed() || frame.detached) {
      frames.delete(node)
    }
  }
}

function onPendingChanged(event: IpcMainEvent, pending: unknown): void {
  const frame = event.senderFrame
  if (!frame || typeof pending !== 'boolean') {
    return
  }
  const frames = pending ? framesOf(event.sender) : guestFrames.get(event.sender)
  if (!frames) {
    return
  }
  pruneRemovedFrames(frames)
  const previous = frames.get(frame.frameTreeNodeId)
  if (pending && previous?.frame !== frame) {
    frames.set(frame.frameTreeNodeId, { id: randomUUID(), frame })
  } else if (!pending && previous?.frame === frame) {
    frames.delete(frame.frameTreeNodeId)
  }
  notifyBrowserPasskeyRequestChange(event.sender)
}

/** Receives what every watched page reports; once per app. */
export function listenForBrowserPasskeyRequests(): void {
  ipcMain.on(BROWSER_PASSKEY_REQUEST_PENDING_CHANNEL, onPendingChanged)
}

/** Watches the session's pages for passkey requests, which Electron neither shows nor reports. */
export function watchBrowserPasskeyRequests(browserSession: Session): void {
  if (
    !registerBrowserSessionFramePreload(
      browserSession,
      PRELOAD_ID,
      BROWSER_PASSKEY_REQUEST_PRELOAD_FILE
    )
  ) {
    console.warn('[browser-webauthn] Passkey request preload is missing')
  }
}

export function unwatchBrowserPasskeyRequests(browserSession: Session): void {
  unregisterBrowserSessionFramePreload(browserSession, PRELOAD_ID)
}

function livePendingFrames(webContentsId: number): Map<number, PendingFrame> | undefined {
  const guest = activeGuests.get(webContentsId)
  const frames = guest && guestFrames.get(guest)
  if (frames) {
    pruneRemovedFrames(frames)
    if (!frames.size) {
      activeGuests.delete(webContentsId)
    }
  }
  return frames
}

export function browserGuestsWithPasskeyRequests(): Iterable<WebContents> {
  return activeGuests.values()
}

export function getBrowserPasskeyFallbackRequest(webContentsId: number):
  | {
      requestId: string
      origin: string
    }
  | undefined {
  const pending = livePendingFrames(webContentsId)?.values().next().value
  return pending ? { requestId: pending.id, origin: pending.frame.origin } : undefined
}

export function cancelBrowserPasskeyFallbackRequest(
  webContentsId: number,
  requestId: string
): boolean {
  const frames = livePendingFrames(webContentsId)
  if (frames) {
    for (const pending of frames.values()) {
      if (pending.id === requestId) {
        pending.frame.send(BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL)
        return true
      }
    }
  }
  return false
}

/** The origin of a frame on this page that is waiting on a passkey request, if any. */
export function getBrowserPasskeyRequest(webContentsId: number): BrowserPasskeyRequest | undefined {
  const pending = livePendingFrames(webContentsId)?.values().next().value
  return pending ? { origin: pending.frame.origin } : undefined
}

/** Rejects the page's pending passkey requests as cancelled; false when none was pending. */
export function cancelBrowserPasskeyRequests(webContentsId: number): boolean {
  const frames = livePendingFrames(webContentsId)
  if (!frames?.size) {
    return false
  }
  for (const { frame } of frames.values()) {
    frame.send(BROWSER_PASSKEY_REQUEST_CANCEL_CHANNEL)
  }
  return true
}
