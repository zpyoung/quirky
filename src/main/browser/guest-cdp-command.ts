import type { WebContents } from 'electron'
import { BrowserError } from './browser-error'
import { withAgentInputInjection } from './agent-input-injection'
import {
  assertRemoteCliPageAccess,
  readRemoteCliAdmittedPage,
  trackRemoteCliInput
} from './remote-cli-page-admission'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import {
  captureOffscreenPage,
  changeOffscreenPageViewport,
  isOffscreenBrowserGuest
} from './offscreen-page-viewport-capture-gate'
import { sendOffscreenPagePointerInput } from './offscreen-frame-pointer-route'
import { creditBrowserViewerPrintInput } from './browser-page-input-credit'

// Why: Chromium resizes the page's view for these without checking the view still exists
// (WebContentsImpl::SetDeviceEmulationSize). A crashed renderer takes its view with it until the
// reload builds a new one, so one of these sent in that gap segfaults Quirky's main process.
const VIEW_RESIZING_CDP_METHODS: ReadonlySet<string> = new Set([
  'Emulation.setDeviceMetricsOverride',
  'Emulation.setVisibleSize'
])

type GuestCdpTarget = Pick<
  WebContents,
  'id' | 'isDestroyed' | 'isCrashed' | 'setIgnoreMenuShortcuts'
> & {
  debugger: Pick<WebContents['debugger'], 'sendCommand'>
  isOffscreen?: () => boolean
  mainFrame?: WebContents['mainFrame']
}

const metricsEpochByGuest = new WeakMap<GuestCdpTarget, number>()

export function readGuestDeviceMetricsEpoch(guest: GuestCdpTarget): number {
  return metricsEpochByGuest.get(guest) ?? 0
}

function assertGuestCanResize(guest: GuestCdpTarget): void {
  assertRemoteCliPageAccess(guest.id)
  if (guest.isDestroyed() || guest.isCrashed()) {
    throw new BrowserError(
      'browser_cdp_error',
      'The page crashed; its viewport can be changed again once it reloads.'
    )
  }
}

export function sendGuestViewportMetrics(
  guest: GuestCdpTarget,
  metrics: Record<string, unknown>,
  size: Record<string, unknown>
): Promise<number> {
  return readRemoteCliAdmittedPage(guest.id, () => {
    const epoch = readGuestDeviceMetricsEpoch(guest) + 1
    metricsEpochByGuest.set(guest, epoch)
    return changeOffscreenPageViewport(guest, async () => {
      assertGuestCanResize(guest)
      const applied = guest.debugger.sendCommand('Emulation.setDeviceMetricsOverride', metrics)
      // Chromium executes both writes in arrival order; visible-size is advisory.
      const visible = withTimeout(
        guest.debugger.sendCommand('Emulation.setVisibleSize', size),
        1000,
        undefined
      )
      await Promise.all([applied, visible])
      return epoch
    })
  })
}

/**
 * The gate for guest CDP commands: every viewport writer and every sender that forwards a caller's
 * method (agent bridge, CDP proxy) goes through here, so none can hand Chromium a command that
 * crashes the app while the guest's renderer is dead.
 */
export function sendGuestCdpCommand(
  guest: GuestCdpTarget,
  method: string,
  params?: Record<string, unknown>,
  sessionId?: string
): Promise<unknown> {
  const send = (): Promise<unknown> => {
    // Why same task as the send: isCrashed() flips in the same Chromium task that drops the view,
    // so checking right before sendCommand leaves no gap for the renderer to die in between.
    if (VIEW_RESIZING_CDP_METHODS.has(method) && (guest.isDestroyed() || guest.isCrashed())) {
      return Promise.reject(
        new BrowserError(
          'browser_cdp_error',
          'The page crashed; its viewport can be changed again once it reloads.'
        )
      )
    }
    const sendRaw = (
      command: string,
      args?: Record<string, unknown>,
      targetSession?: string
    ): Promise<unknown> => {
      const type = args?.type
      if (
        (command === 'Input.dispatchMouseEvent' &&
          (type === 'mousePressed' || type === 'mouseReleased')) ||
        (command === 'Input.dispatchKeyEvent' && (type === 'keyDown' || type === 'rawKeyDown')) ||
        (command === 'Input.dispatchTouchEvent' && (type === 'touchStart' || type === 'touchEnd'))
      ) {
        assertRemoteCliPageAccess(guest.id)
        creditBrowserViewerPrintInput(guest)
      }
      return Promise.resolve(
        targetSession === undefined
          ? guest.debugger.sendCommand(command, args)
          : guest.debugger.sendCommand(command, args, targetSession)
      )
    }
    return trackRemoteCliInput(guest.id, method, params, () =>
      method === 'Input.dispatchMouseEvent' &&
      sessionId === undefined &&
      params &&
      isOffscreenBrowserGuest(guest)
        ? sendOffscreenPagePointerInput(guest, sendRaw, params)
        : sendRaw(method, params, sessionId)
    )
  }
  // Why: only a host's own work carries its scope; desktop-owned sends are never refused here.
  // Why inputs are checked only as sent: a press that landed counts even if the host is revoked
  // before it answers, and its answer carries nothing from the page.
  if (method.startsWith('Input.')) {
    // Why: every Input sent here is an agent's or a remote viewer's, never this desktop user's, so
    // the guest's own handlers must not read it as a reason to move splits, history or shortcuts.
    return withAgentInputInjection(guest, send)
  }
  if (VIEW_RESIZING_CDP_METHODS.has(method) || method === 'Emulation.clearDeviceMetricsOverride') {
    // Stamp before waiting on the gate: a queued external writer invalidates the cache immediately.
    metricsEpochByGuest.set(guest, readGuestDeviceMetricsEpoch(guest) + 1)
    if (isOffscreenBrowserGuest(guest)) {
      return readRemoteCliAdmittedPage(guest.id, () =>
        changeOffscreenPageViewport(guest, () => {
          assertRemoteCliPageAccess(guest.id)
          return send()
        })
      )
    }
  }
  if (method === 'Page.captureScreenshot' && isOffscreenBrowserGuest(guest)) {
    return readRemoteCliAdmittedPage(guest.id, () =>
      captureOffscreenPage(guest, () => {
        assertRemoteCliPageAccess(guest.id)
        return send()
      })
    )
  }
  return readRemoteCliAdmittedPage(guest.id, send)
}
