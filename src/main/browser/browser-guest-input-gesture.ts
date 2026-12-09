import type { WebContents } from 'electron'
import { isAgentInjectingInput } from './agent-input-injection'
import { BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL } from '../../shared/browser-guest-link-chord-click'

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

export function forgetBrowserGuestInputGestures(guest: WebContents): void {
  gestureEpochByGuest.set(guest, (gestureEpochByGuest.get(guest) ?? 0) + 1)
}

export type BrowserGuestInputGesture = {
  /** Single-use: one observed click cannot be replayed into a second window or tab. */
  consume: () => ObservedBrowserGuestGesture | null
  /** Single-use: whether the click that funds this open was a Shift+Cmd click the page reported. */
  takeSystemBrowserChord: () => boolean
  dispose: () => void
}

export function trackBrowserGuestInputGesture(
  guest: WebContents,
  now: () => number = Date.now,
  {
    onActivatingInput,
    isAgentCommandShownHere
  }: {
    onActivatingInput?: (byAgent: boolean) => void
    isAgentCommandShownHere?: (guestId: number) => boolean
  } = {}
): BrowserGuestInputGesture {
  let lastGestureAt: number | null = null
  let lastGestureIsMouse = false
  let lastGestureByAgent = false
  let fromThisDesktop = false
  let gestureEpoch = 0
  let systemBrowserChord = false
  const isFresh = (): boolean => {
    const elapsed = lastGestureAt === null ? -1 : now() - lastGestureAt
    return (
      elapsed >= 0 &&
      elapsed <= BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS &&
      gestureEpoch === (gestureEpochByGuest.get(guest) ?? 0)
    )
  }
  const onInputEvent = (_event: Electron.Event, input: Electron.InputEvent): void => {
    if (isActivatingBrowserGuestInput(input)) {
      lastGestureAt = now()
      lastGestureIsMouse = ACTIVATING_MOUSE_TYPES.has(input.type)
      lastGestureByAgent = isAgentInjectingInput(guest)
      systemBrowserChord = false
      gestureEpoch = gestureEpochByGuest.get(guest) ?? 0
      fromThisDesktop = !lastGestureByAgent || isAgentCommandShownHere?.(guest.id) === true
      onActivatingInput?.(lastGestureByAgent)
    }
  }
  // Why: Electron omits modifiers on guest mouse events, so the preload reports the chord; it only
  // qualifies a fresh desktop mouse click that main itself observed.
  const onIpcMessage = (_event: Electron.Event, channel: string, payload: unknown): void => {
    if (
      channel === BROWSER_GUEST_LINK_CHORD_CLICK_CHANNEL &&
      lastGestureIsMouse &&
      !lastGestureByAgent &&
      isFresh()
    ) {
      systemBrowserChord = isSystemBrowserLinkChord(payload)
    }
  }
  let attached = false
  try {
    guest.on('input-event', onInputEvent)
    guest.on('ipc-message', onIpcMessage)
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
    dispose: () => {
      lastGestureAt = null
      systemBrowserChord = false
      if (!attached) {
        return
      }
      attached = false
      try {
        guest.off('input-event', onInputEvent)
        guest.off('ipc-message', onIpcMessage)
      } catch {}
    }
  }
}
