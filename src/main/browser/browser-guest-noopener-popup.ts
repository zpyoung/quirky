import type { WebContents } from 'electron'
import type { BrowserGuestInputGesture } from './browser-guest-input-gesture'
import {
  isWebviewGuestWebContents,
  markBrowserSessionGuestPartitionPoisoned
} from './browser-guest-shared-worker-guard'
import { parseBrowserPopupWindowFeatures } from './browser-popup-window-features'
import { SAFE_POPUP_WINDOW_OPTIONS } from './browser-manager-types'
import {
  allowNativeBrowserPopup,
  discardBrowserPopupContents,
  isNativeBrowserPopupRequest
} from './browser-popup-native-window'
import { openPopupWithOriginBar, type PopupChildWindowOptions } from './popup-origin-bar-window'

type NavFields = { url: string; frameName?: string; features?: string }
type ResolveReq = NavFields & { source: WebContents; gesture: BrowserGuestInputGesture } & {
  postBody?: Electron.PostBody | null
}
export function resolveGuestNoOpenerPopup(input: ResolveReq) {
  const { source, gesture, postBody } = input
  const nav = gesture.consumeNoOpenerNavigation(input)
  const pf = parseBrowserPopupWindowFeatures(input.features)
  const noOpener = !postBody && isWebviewGuestWebContents(source) && (pf.noopener || nav !== null)
  const restricted = nav?.sandboxed || gesture.hasRestrictedSandbox(source.mainFrame, nav?.frame)
  const preserveSandbox = noOpener && restricted
  return {
    // Exclude POST (drops body and Lax/Strict CSRF checks); Electron loadURL has no initiator option for GET.
    isGuestNoOpener: noOpener && !preserveSandbox,
    preserveSandbox,
    suppressReferrer: pf.noreferrer || nav?.suppressReferrer === true,
    parsedFeatures: pf
  }
}

export type GuestNoOpenerPopupResolution = ReturnType<typeof resolveGuestNoOpenerPopup>

export function popupChildOpener(options: PopupChildWindowOptions): Electron.WebFrameMain | null {
  return (options.nativeWindow?.webContents ?? options.webContents)?.opener ?? null
}

export function discardPopupChildWindow(
  options: PopupChildWindowOptions,
  url: string
): Electron.WebContents {
  if (options.webContents && !options.nativeWindow) {
    // Discarding directly avoids flashing an origin-bar window that would close at once.
    discardBrowserPopupContents(options.webContents)
    return options.webContents
  }
  return openPopupWithOriginBar(options, url, () => false).contentWebContents
}

type Opts = PopupChildWindowOptions
type ManagedPopupInput = NavFields &
  Partial<Record<'onDirectStart' | 'onDirectSettled', () => void>> & {
    guest: WebContents
    disposition?: string
    referrer?: Electron.Referrer
  } & {
    noOpener: GuestNoOpenerPopupResolution
    baseOptions?: Electron.BrowserWindowConstructorOptions
  } & { nativeOpensAsTab?: boolean } & {
    hasOwner: () => boolean
    openDirect?: (o: Opts) => void
  } & { tryOpenAsTabWithoutOpener?: (o: Electron.WebFrameMain | null) => boolean } & {
    createChildWindow: (o: Opts) => WebContents
  }

/** Builds the setWindowOpenHandler response for a local or route guest child popup. */
export function buildManagedGuestChildPopupResponse(
  input: ManagedPopupInput
): Electron.WindowOpenHandlerResponse {
  const { guest, noOpener } = input
  const safe = input.baseOptions ?? SAFE_POPUP_WINDOW_OPTIONS
  if (noOpener.isGuestNoOpener) {
    // Defer direct noopener creation outside Electron's synchronous CanCreateWindow handler.
    input.onDirectStart?.()
    const { noopener: _n, noreferrer: _r, ...bounds } = noOpener.parsedFeatures
    const webPreferences = { ...SAFE_POPUP_WINDOW_OPTIONS.webPreferences, session: guest.session }
    const httpReferrer = !noOpener.suppressReferrer && input.referrer?.url ? input.referrer : null
    const base = input.baseOptions ?? { ...safe, webPreferences }
    const init = httpReferrer ? { initialLoadOptions: { httpReferrer } } : {}
    const opts: Opts = { ...base, ...bounds, loadInitialUrl: true, ...init }
    const open = input.openDirect ?? ((o) => void (input.hasOwner() && input.createChildWindow(o)))
    setImmediate(() => {
      try {
        void (!guest.isDestroyed() && open(opts))
      } finally {
        input.onDirectSettled?.()
      }
    })
    return { action: 'deny' }
  }
  void (noOpener.preserveSandbox && markBrowserSessionGuestPartitionPoisoned(guest.session))
  const openAsTab = (o: PopupChildWindowOptions, allowTab = true): WebContents | null => {
    const child = o.nativeWindow?.webContents ?? o.webContents
    const noOp = isWebviewGuestWebContents(guest) && child?.opener === null
    void (noOp && markBrowserSessionGuestPartitionPoisoned(guest.session))
    const ok = allowTab && !noOpener.preserveSandbox
    const tab = ok && input.tryOpenAsTabWithoutOpener?.(popupChildOpener(o))
    return tab ? discardPopupChildWindow(o, input.url) : null
  }
  if (isNativeBrowserPopupRequest(input)) {
    return allowNativeBrowserPopup({
      opener: guest,
      options: safe,
      background: input.disposition === 'background-tab',
      canPresent: input.hasOwner,
      onCreated: (o) => openAsTab(o, input.nativeOpensAsTab !== false) ?? input.createChildWindow(o)
    })
  }
  // Restrict page-requested chrome so native popups remain verifiable and escapable.
  const childOpts = (o: PopupChildWindowOptions): PopupChildWindowOptions => {
    const webPreferences = { ...o.webPreferences, session: guest.session }
    return input.baseOptions ? o : { ...o, webPreferences }
  }
  return {
    action: 'allow',
    overrideBrowserWindowOptions: input.baseOptions ?? SAFE_POPUP_WINDOW_OPTIONS,
    createWindow: (o: Opts) => openAsTab(o) ?? input.createChildWindow(childOpts(o))
  }
}
