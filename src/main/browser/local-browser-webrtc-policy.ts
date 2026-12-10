import { app, powerMonitor, type Session, type WebContents } from 'electron'
import { onProxySessionReadinessChanged } from '../network/proxy-session-readiness-listeners'
import { attachGuestNavigationTracking } from './local-browser-webrtc-navigation-tracker'
import { createTrackedGuestState, fenceTrackedGuest } from './local-browser-webrtc-probe-targets'
import {
  FOCUS_REVERIFY_COOLDOWN_MS,
  fenceSessionForCooldownReverify,
  getOrCreateSessionEntry,
  getTrackedSessionEntries,
  removeTrackedGuestFromSession,
  requestGuestReverification,
  requestSessionReverification,
  reverifyAllTrackedSessions,
  reverifyOrInvalidateSessionEntry
} from './local-browser-webrtc-session-state'

export { FOCUS_REVERIFY_COOLDOWN_MS }

let guardInstalled = false

/** Fence and re-verify all tracked local profile guests after wake, unlock, or network return. */
export function reverifyLocalBrowserWebRtcPolicies(): void {
  reverifyAllTrackedSessions()
}

function reverifyTrackedSessionsOnFocus(): void {
  const now = performance.now()
  for (const entry of getTrackedSessionEntries()) {
    const elapsed =
      entry.lastSessionReverifyAt === null ? Infinity : now - entry.lastSessionReverifyAt
    const withinCooldown = elapsed >= 0 && elapsed < FOCUS_REVERIFY_COOLDOWN_MS
    if (!withinCooldown) {
      reverifyOrInvalidateSessionEntry(entry, now)
      continue
    }
    const shouldScheduleReverify = fenceSessionForCooldownReverify(entry)
    if (!shouldScheduleReverify || entry.focusReverifyTimer !== null) {
      continue
    }
    const delayMs = Math.max(1, Math.ceil(FOCUS_REVERIFY_COOLDOWN_MS - elapsed))
    const timer = setTimeout(() => {
      entry.focusReverifyTimer = null
      reverifyOrInvalidateSessionEntry(entry, performance.now())
    }, delayMs)
    timer.unref?.()
    entry.focusReverifyTimer = timer
  }
}

function trackLocalBrowserContents(guest: WebContents): void {
  const guestSession = guest.session
  const guestState = createTrackedGuestState()
  getOrCreateSessionEntry(guestSession).guests.set(guest, guestState)
  const detachNavigation = attachGuestNavigationTracking(guest, guestState, {
    onRequireGuestReverify: () => requestGuestReverification(guestSession, guest),
    onRequireFence: () => {
      guestState.probeGeneration += 1
      guestState.reverifyRequested = false
      fenceTrackedGuest(guest, guestState)
    }
  })
  guest.once('destroyed', () => {
    detachNavigation()
    removeTrackedGuestFromSession(guestSession, guest)
  })
  requestGuestReverification(guestSession, guest, { checkBaseline: true })
}

/** Fence local profile contents before navigation, including popups and offscreen pages. */
export function ensureLocalBrowserWebRtcGuard(
  isLocalProfileSession: (candidate: Session) => boolean
): void {
  if (guardInstalled) {
    return
  }
  guardInstalled = true
  onProxySessionReadinessChanged(requestSessionReverification)
  app.on('browser-window-focus', reverifyTrackedSessionsOnFocus)
  powerMonitor.on('resume', reverifyLocalBrowserWebRtcPolicies)
  powerMonitor.on('unlock-screen', reverifyLocalBrowserWebRtcPolicies)
  app.on('web-contents-created', (_event, contents) => {
    if (!contents.isDestroyed() && isLocalProfileSession(contents.session)) {
      trackLocalBrowserContents(contents)
    }
  })
}
