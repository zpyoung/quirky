import type { WebContents } from 'electron'
import { isAgentInjectingInput } from './agent-input-injection'
import { BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from '../../shared/browser-guest-link-chord-click'
import {
  BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL,
  createNoOpenerNavigationTracker,
  type NoOpenerNavigationTracker
} from '../../shared/browser-guest-noopener-navigation'

// Why: Electron's window-open details carry no user-activation flag, so main keeps its own
// browser-process input timeline instead of trusting anything the page can synthesize.
const ACTIVATING_INPUT_TYPES: ReadonlySet<string> = new Set([
  'mouseDown',
  'mouseUp',
  'keyDown',
  'rawKeyDown',
  'char',
  'touchStart',
  'touchEnd',
  'gestureTap',
  'pointerDown',
  'pointerUp'
])

export const BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS = 1_000

const ACTIVATING_MOUSE_TYPES: ReadonlySet<string> = new Set(['mouseDown', 'mouseUp'])

/** A click, tap or keypress the user made, as opposed to a pointer move or wheel. */
export function isActivatingBrowserGuestInput(input: Electron.InputEvent | undefined): boolean {
  return typeof input?.type === 'string' && ACTIVATING_INPUT_TYPES.has(input.type)
}

function parseLinkChordClick(
  payload: unknown
): { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean } | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const flag = (key: string): boolean =>
    Object.getOwnPropertyDescriptor(payload, key)?.value === true
  return {
    shiftKey: flag('shiftKey'),
    metaKey: flag('metaKey'),
    ctrlKey: flag('ctrlKey'),
    altKey: flag('altKey')
  }
}

/** Shift+Cmd on a click sends the link to the system browser, as elsewhere in Quirky. */
export function isSystemBrowserLinkChord(payload: unknown): boolean {
  const parsed = parseLinkChordClick(payload)
  return Boolean(parsed && parsed.shiftKey && !parsed.altKey && parsed.metaKey && !parsed.ctrlKey)
}

export type ObservedBrowserGuestGesture = { byAgent: boolean; fromThisDesktop: boolean }

const gestureEpochByGuest = new WeakMap<WebContents, number>()
const directPressByGuest = new WeakMap<WebContents, { at: number; epoch: number }>()

export function takeDirectBrowserGuestPress(guest: WebContents): boolean {
  const press = directPressByGuest.get(guest)
  directPressByGuest.delete(guest)
  return (
    press !== undefined &&
    press.epoch === (gestureEpochByGuest.get(guest) ?? 0) &&
    isRecentBrowserGuestInput(press.at, Date.now())
  )
}

export function forgetBrowserGuestInputGestures(guest: WebContents): void {
  gestureEpochByGuest.set(guest, (gestureEpochByGuest.get(guest) ?? 0) + 1)
}

export type BrowserGuestInputGesture = {
  /** Single-use: one observed click cannot be replayed into a second window or tab. */
  consume: () => ObservedBrowserGuestGesture | null
  /** Single-use: whether the click that funds this open was a Shift+Cmd click the page reported. */
  takeSystemBrowserChord: () => boolean
  /** Single-use: matches a pending preload-reported noopener link or form navigation for this request. */
  consumeNoOpenerNavigation: NoOpenerNavigationTracker['consume']
  hasRestrictedSandbox: NoOpenerNavigationTracker['hasRestrictedSandbox']
  dispose: () => void
}

function isRecentBrowserGuestInput(observedAt: number, currentTime: number): boolean {
  const elapsed = currentTime - observedAt
  return elapsed >= 0 && elapsed <= BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS
}

export function trackBrowserGuestInputGesture(
  guest: WebContents,
  now: () => number = Date.now,
  {
    onActivatingInput,
    isDirectDesktopInput,
    isAgentCommandShownHere
  }: {
    onActivatingInput?: (byAgent: boolean) => void
    isDirectDesktopInput?: () => boolean
    isAgentCommandShownHere?: (guestId: number) => boolean
  } = {}
): BrowserGuestInputGesture {
  let lastGestureAt: number | null = null
  let lastGestureIsMouse = false
  let lastGestureByAgent = false
  let fromThisDesktop = false
  let gestureEpoch = 0
  let noOpenerEpoch = 0
  let systemBrowserChord = false
  const noOpener = createNoOpenerNavigationTracker(now, isRecentBrowserGuestInput)
  const discardInvalidatedNoOpenerNavigation = (): void => {
    const epoch = gestureEpochByGuest.get(guest) ?? 0
    if (noOpenerEpoch !== epoch) {
      noOpenerEpoch = epoch
      noOpener.record(null)
    }
  }
  const isFresh = (): boolean =>
    lastGestureAt !== null &&
    gestureEpoch === (gestureEpochByGuest.get(guest) ?? 0) &&
    isRecentBrowserGuestInput(lastGestureAt, now())
  const onInputEvent = (_event: Electron.Event, input: Electron.InputEvent): void => {
    if (isActivatingBrowserGuestInput(input)) {
      lastGestureAt = now()
      lastGestureIsMouse = ACTIVATING_MOUSE_TYPES.has(input.type)
      lastGestureByAgent = isAgentInjectingInput(guest)
      systemBrowserChord = false
      gestureEpoch = gestureEpochByGuest.get(guest) ?? 0
      if (input.type === 'mouseDown') {
        const nonPrimary =
          input.modifiers?.includes('rightbuttondown') ||
          input.modifiers?.includes('middlebuttondown')
        if (!nonPrimary && !lastGestureByAgent && isDirectDesktopInput?.()) {
          directPressByGuest.set(guest, { at: lastGestureAt, epoch: gestureEpoch })
        } else {
          directPressByGuest.delete(guest)
        }
      }
      fromThisDesktop = !lastGestureByAgent || isAgentCommandShownHere?.(guest.id) === true
      noOpener.record(null)
      onActivatingInput?.(lastGestureByAgent)
    }
  }
  // Why: Electron omits modifiers on guest mouse events, so the preload reports the chord; it only
  // qualifies a fresh desktop mouse click that main itself observed.
  const onIpcMessage = (event: Electron.IpcMainEvent, channel: string, payload: unknown): void => {
    if (channel === BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL) {
      discardInvalidatedNoOpenerNavigation()
      noOpener.record(payload, event)
      return
    }
    if (
      channel === BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL &&
      lastGestureIsMouse &&
      !lastGestureByAgent &&
      isFresh()
    ) {
      systemBrowserChord = isSystemBrowserLinkChord(payload)
    }
  }
  const onDidNavigate = (): void => {
    directPressByGuest.delete(guest)
    noOpener.reset()
  }
  let attached = false
  try {
    guest.on('input-event', onInputEvent)
    guest.on('ipc-message', onIpcMessage)
    guest.on('did-navigate', onDidNavigate)
    attached = true
  } catch {
    // Fail closed: an unobservable input stream never counts as a gesture.
  }
  return {
    takeSystemBrowserChord: () => {
      const chord =
        attached && systemBrowserChord && lastGestureIsMouse && !lastGestureByAgent && isFresh()
      systemBrowserChord = false
      return chord
    },
    consume: () => {
      const observed =
        attached && isFresh() ? { byAgent: lastGestureByAgent, fromThisDesktop } : null
      lastGestureAt = null
      systemBrowserChord = false
      return observed
    },
    consumeNoOpenerNavigation: (request) => {
      if (!attached) {
        return null
      }
      discardInvalidatedNoOpenerNavigation()
      return noOpener.consume(request)
    },
    hasRestrictedSandbox: noOpener.hasRestrictedSandbox,
    dispose: () => {
      lastGestureAt = null
      directPressByGuest.delete(guest)
      systemBrowserChord = false
      noOpener.reset()
      if (!attached) {
        return
      }
      attached = false
      try {
        guest.off('input-event', onInputEvent)
        guest.off('ipc-message', onIpcMessage)
        guest.off('did-navigate', onDidNavigate)
      } catch {}
    }
  }
}
