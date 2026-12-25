// Coordinates the single main->renderer window-close-request subscription (owned
// by the always-mounted App root) with the rich close-confirmation handler in
// Terminal, which mounts once any workspace — the floating panel included — holds
// tabs. Without this, quitting on the landing page with no tabs anywhere — where
// Terminal (and its listener) is not mounted — sends 'window:close-requested' to a renderer with no handler, so
// confirmWindowClose() is never called and the window never closes (#5144).
//
// It also runs pre-close guards: surfaces with unsaved work (e.g. the Settings
// Git AI Author prompt editors) register a guard so quitting prompts the user to
// save/discard instead of being silently vetoed by a beforeunload handler.

import { showShutdownCheckpointFailureToast } from '@/lib/shutdown-checkpoint-failure-toast'
import { QUIRKY_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../shared/renderer-shutdown-events'

export type WindowCloseRequestHandler = (data: { isQuitting: boolean }) => void

/** Returns true to allow the close to proceed, false to cancel it (e.g. the user
 *  picked "Cancel" in an unsaved-changes prompt). */
export type WindowCloseGuard = () => boolean | Promise<boolean>

let activeHandler: WindowCloseRequestHandler | null = null
// Why: lets the shutdown checkpoint tell an app-level quit/close (durable-session
// degradation is acceptable — the alternative is a quit the user can only complete
// with SIGKILL, #15352) from an arbitrary unload, where it must stay strict.
let windowCloseCheckpointInProgress = false

export function isWindowCloseCheckpointInProgress(): boolean {
  return windowCloseCheckpointInProgress
}

export function runWithWindowCloseCheckpointScope<T>(fn: () => T): T {
  windowCloseCheckpointInProgress = true
  try {
    return fn()
  } finally {
    windowCloseCheckpointInProgress = false
  }
}

let windowCloseConfirmed = false

/** True for both unloads of a window close: the checkpoint dispatch and the native one after it. */
export function isWindowCloseUnload(): boolean {
  return windowCloseCheckpointInProgress || windowCloseConfirmed
}

/** Closes the window once every prompt has allowed it, unless the shutdown checkpoint vetoes. */
export function confirmNativeWindowClose(): void {
  const accepted = runWithWindowCloseCheckpointScope(() =>
    window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  )
  if (!accepted) {
    // Why: a checkpoint-vetoed quit used to die here with no dialog and no log,
    // leaving SIGKILL as the only exit (#15352). Dirty-file vetoes publish no reason.
    showShutdownCheckpointFailureToast()
    return
  }
  windowCloseConfirmed = true
  // A vetoed close leaves the window open, so its next unload is a new decision.
  window.addEventListener(
    QUIRKY_RENDERER_UNLOAD_PREVENTED_EVENT,
    () => {
      windowCloseConfirmed = false
    },
    { once: true }
  )
  window.api.ui.confirmWindowClose()
}

const closeGuards = new Map<WindowCloseGuard, (() => boolean) | undefined>()
// Why: a guard can await a dialog; ignore re-entrant close requests (main resends
// 'window:close-requested' on each attempt) so we don't stack duplicate prompts.
let closeInFlight = false

/** Terminal registers its rich handler while mounted; passing null on unmount
 *  hands the decision back to the App-root fallback. */
export function setWindowCloseRequestHandler(handler: WindowCloseRequestHandler | null): void {
  activeHandler = handler
}

export function getWindowCloseRequestHandler(): WindowCloseRequestHandler | null {
  return activeHandler
}

/** Register a pre-close guard and, optionally, a noninteractive check for renderer switches. */
export function registerWindowCloseGuard(
  guard: WindowCloseGuard,
  canTransition?: () => boolean
): () => void {
  closeGuards.set(guard, canTransition)
  return () => {
    closeGuards.delete(guard)
  }
}

export function hasPendingWindowCloseWork(): boolean {
  if (closeInFlight) {
    return true
  }
  for (const canTransition of closeGuards.values()) {
    if (canTransition?.() === false) {
      return true
    }
  }
  return false
}

async function runWindowCloseGuards(): Promise<boolean> {
  for (const guard of closeGuards.keys()) {
    if (!(await guard())) {
      return false
    }
  }
  return true
}

/** Route a main-process close request: run pre-close guards first (cancel if any
 *  vetoes), then delegate to Terminal's rich handler when mounted, else confirm
 *  directly. Why confirm directly: with no workbench mounted there are no
 *  terminals or editor tabs to protect, so blocking would just deadlock the
 *  window (#5144). */
export async function dispatchWindowCloseRequest(data: { isQuitting: boolean }): Promise<void> {
  if (closeInFlight) {
    return
  }
  closeInFlight = true
  try {
    if (!(await runWindowCloseGuards())) {
      return
    }
  } finally {
    closeInFlight = false
  }
  if (activeHandler) {
    activeHandler(data)
    return
  }
  confirmNativeWindowClose()
}
