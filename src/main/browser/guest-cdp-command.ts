import type { WebContents } from 'electron'
import { BrowserError } from './browser-error'
import { withAgentInputInjection } from './agent-input-injection'
import { readRemoteCliAdmittedPage, trackRemoteCliInput } from './remote-cli-page-admission'
import { sendOffscreenPagePointerInput } from './offscreen-frame-pointer-route'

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
}

const offscreenBrowserGuests = new WeakSet<GuestCdpTarget>()

export function markOffscreenBrowserGuest(guest: GuestCdpTarget): void {
  offscreenBrowserGuests.add(guest)
}

export function isOffscreenBrowserGuest(guest: GuestCdpTarget): boolean {
  return offscreenBrowserGuests.has(guest) || guest.isOffscreen?.() === true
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
    ): Promise<unknown> =>
      Promise.resolve(
        targetSession === undefined
          ? guest.debugger.sendCommand(command, args)
          : guest.debugger.sendCommand(command, args, targetSession)
      )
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
  return readRemoteCliAdmittedPage(guest.id, send)
}
