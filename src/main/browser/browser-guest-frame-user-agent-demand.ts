import { webFrameMain } from 'electron'
import { isHeaderRewriteSiteHost } from '../../shared/browser-site-hosts'
import { BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL } from '../../shared/browser-subframe-unload'
import {
  getBrowserProcessUserAgentIdentity,
  isBrowserProcessUserAgentInitialized
} from './browser-process-user-agent'
import {
  clearBrowserGuestUserAgentDemand,
  setBrowserGuestUserAgentDemand
} from './browser-session-ua-demand'

const FRAME_REMOVAL_DELAY_MS = 250
const FIRST_POPUP_RECHECK_MS = 2_000
const LAST_POPUP_RECHECK_MS = 16_000

type Timer = NodeJS.Timeout
type FrameDemand = {
  frames: Map<number, Electron.WebFrameMain>
  removalCheck?: Timer
  checkAgain?: boolean
  popupCheck?: Timer
}

const tracked = new WeakMap<Electron.WebContents, FrameDemand>()
const popupGuests = new WeakSet<Electron.WebContents>()

function needsSiteRewrite(url: string): boolean {
  if (
    !isBrowserProcessUserAgentInitialized() ||
    getBrowserProcessUserAgentIdentity().mode !== 'native'
  ) {
    return false
  }
  const hostname = URL.parse(url)?.hostname
  return hostname !== undefined && isHeaderRewriteSiteHost(hostname)
}

export function clearBrowserGuestSubframeUserAgentDemand(guest: Electron.WebContents): void {
  const state = tracked.get(guest)
  if (state) {
    tracked.delete(guest)
    clearTimeout(state.removalCheck)
    clearTimeout(state.popupCheck)
    setBrowserGuestUserAgentDemand(guest, 'frame', false)
  }
}

function frameGone(frame: Electron.WebFrameMain): boolean {
  try {
    return frame.isDestroyed() || frame.detached
  } catch {
    return true
  }
}

function requestRemovalCheck(guest: Electron.WebContents, state: FrameDemand): void {
  if (state.removalCheck) {
    state.checkAgain = true
    return
  }
  state.removalCheck = setTimeout(() => {
    state.removalCheck = undefined
    if (guest.isDestroyed()) {
      clearBrowserGuestSubframeUserAgentDemand(guest)
      return
    }
    for (const [id, frame] of state.frames) {
      if (frameGone(frame)) {
        state.frames.delete(id)
      }
    }
    if (state.frames.size === 0) {
      clearBrowserGuestSubframeUserAgentDemand(guest)
    } else if (state.checkAgain) {
      state.checkAgain = false
      requestRemovalCheck(guest, state)
    }
  }, FRAME_REMOVAL_DELAY_MS)
  state.removalCheck.unref()
}

// Back off if a popup frame does not run the session preload to report its removal.
function requestPopupRemovalCheck(
  guest: Electron.WebContents,
  state: FrameDemand,
  delay: number
): void {
  clearTimeout(state.popupCheck)
  state.popupCheck = setTimeout(() => {
    state.popupCheck = undefined
    requestRemovalCheck(guest, state)
    if (delay < LAST_POPUP_RECHECK_MS) {
      requestPopupRemovalCheck(guest, state, delay * 2)
    }
  }, delay)
  state.popupCheck.unref()
}

function trackSiteFrame(guest: Electron.WebContents, frame: Electron.WebFrameMain): void {
  let state = tracked.get(guest)
  if (!state) {
    state = { frames: new Map() }
    tracked.set(guest, state)
    setBrowserGuestUserAgentDemand(guest, 'frame', true)
  }
  const fresh = !state.frames.has(frame.frameTreeNodeId)
  state.frames.set(frame.frameTreeNodeId, frame)
  if (fresh) {
    requestRemovalCheck(guest, state)
    if (popupGuests.has(guest)) {
      requestPopupRemovalCheck(guest, state, FIRST_POPUP_RECHECK_MS)
    }
  }
}

export function noteBrowserGuestSubframeNavigation(
  guest: Electron.WebContents,
  url: string,
  frame: Electron.WebFrameMain | null | undefined
): void {
  if (frame && needsSiteRewrite(url)) {
    trackSiteFrame(guest, frame)
  }
}

export function installBrowserGuestSubframeUserAgentTracking(
  guest: Electron.WebContents
): () => void {
  const settle = (isMainFrame: boolean, processId: number, routingId: number): void => {
    if (isMainFrame || guest.isDestroyed() || !isBrowserProcessUserAgentInitialized()) {
      return
    }
    const frame = webFrameMain.fromId(processId, routingId)
    if (!frame || frameGone(frame)) {
      const state = tracked.get(guest)
      if (state) {
        requestRemovalCheck(guest, state)
      }
    } else if (frame.origin !== 'null' && needsSiteRewrite(frame.url)) {
      trackSiteFrame(guest, frame)
    } else {
      const state = tracked.get(guest)
      if (state?.frames.delete(frame.frameTreeNodeId) && state.frames.size === 0) {
        clearBrowserGuestSubframeUserAgentDemand(guest)
      }
    }
  }
  const onNavigated = (
    _event: Electron.Event,
    _url: string,
    _code: number,
    _status: string,
    isMainFrame: boolean,
    processId: number,
    routingId: number
  ): void => settle(isMainFrame, processId, routingId)
  const onFailed = (
    _event: Electron.Event,
    _code: number,
    _description: string,
    _url: string,
    isMainFrame: boolean,
    processId: number,
    routingId: number
  ): void => settle(isMainFrame, processId, routingId)
  const onUnloaded = (event: Electron.IpcMainEvent, channel: string): void => {
    if (channel !== BROWSER_GUEST_SUBFRAME_UNLOADED_CHANNEL || event.sender !== guest) {
      return
    }
    const state = tracked.get(guest)
    const frame = event.senderFrame
    if (state && (!frame || state.frames.has(frame.frameTreeNodeId))) {
      requestRemovalCheck(guest, state)
    }
  }
  guest.on('did-frame-navigate', onNavigated)
  guest.on('did-fail-provisional-load', onFailed)
  guest.on('ipc-message', onUnloaded)
  return () => {
    clearBrowserGuestSubframeUserAgentDemand(guest)
    if (!guest.isDestroyed()) {
      guest.off('did-frame-navigate', onNavigated)
      guest.off('did-fail-provisional-load', onFailed)
      guest.off('ipc-message', onUnloaded)
    }
  }
}

export function watchBrowserPopupSiteFrameRemoval(guest: Electron.WebContents): void {
  popupGuests.add(guest)
  const state = tracked.get(guest)
  if (state) {
    requestPopupRemovalCheck(guest, state, FIRST_POPUP_RECHECK_MS)
  }
}

/** Route popups skip the browser manager's guest policies. */
export function trackBrowserPopupUserAgentDemand(guest: Electron.WebContents): void {
  if (
    !isBrowserProcessUserAgentInitialized() ||
    getBrowserProcessUserAgentIdentity().mode !== 'native'
  ) {
    return
  }
  let pendingUrl: string | undefined
  const onStart = (
    event: Electron.Event<{
      url: string
      isMainFrame: boolean
      frame?: Electron.WebFrameMain | null
    }>
  ): void => {
    if (event.isMainFrame) {
      pendingUrl = event.url
      setBrowserGuestUserAgentDemand(
        guest,
        'page',
        needsSiteRewrite(event.url) || needsSiteRewrite(guest.getURL())
      )
    } else {
      noteBrowserGuestSubframeNavigation(guest, event.url, event.frame)
    }
  }
  guest.on('did-start-navigation', onStart)
  guest.on('did-redirect-navigation', onStart)
  guest.on('did-navigate', () => {
    pendingUrl = undefined
    setBrowserGuestUserAgentDemand(guest, 'page', needsSiteRewrite(guest.getURL()))
    clearBrowserGuestSubframeUserAgentDemand(guest)
  })
  guest.on('did-fail-provisional-load', (_event, _code, _description, url, isMainFrame) => {
    if (isMainFrame && pendingUrl === url) {
      pendingUrl = undefined
      setBrowserGuestUserAgentDemand(guest, 'page', needsSiteRewrite(guest.getURL()))
    }
  })
  watchBrowserPopupSiteFrameRemoval(guest)
  const disposeSubframes = installBrowserGuestSubframeUserAgentTracking(guest)
  guest.once('destroyed', () => {
    disposeSubframes()
    clearBrowserGuestUserAgentDemand(guest)
  })
}
