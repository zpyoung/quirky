import type { BrowserApi } from '../../../../../preload/api/browser-api'
import type {
  BrowserCaptureCleanPageArgs,
  BrowserCleanPageCapture
} from '../../../../../shared/browser-grab-clean-capture'

/** Where a page's guest tools run: this window's main process, or the runtime that hosts the page. */
export type BrowserGuestToolsTransport = Pick<
  BrowserApi,
  | 'setGrabMode'
  | 'awaitGrabSelection'
  | 'cancelGrab'
  | 'captureSelectionScreenshot'
  | 'extractHoverPayload'
  | 'setAnnotationViewportBridge'
  | 'onGrabModeToggle'
  | 'onGrabActionShortcut'
> &
  Pick<
    BrowserApi,
    'navigateGrabSelection' | 'setGrabLabelAvoidArea' | 'grabPickedElementPresent'
  > & {
    scopedRequests?: boolean
    captureCleanPage?: (
      args: BrowserCaptureCleanPageArgs,
      signal: AbortSignal
    ) => Promise<BrowserCleanPageCapture | null>
  }

export const ipcBrowserGuestToolsTransport: BrowserGuestToolsTransport = {
  scopedRequests: true,
  captureCleanPage: (args) => window.api.browser.captureCleanPage?.(args) ?? Promise.resolve(null),
  navigateGrabSelection: (args) =>
    window.api.browser.navigateGrabSelection?.(args) ??
    Promise.resolve({ ok: false, reason: 'Navigation unavailable' }),
  setGrabLabelAvoidArea: (args) =>
    window.api.browser.setGrabLabelAvoidArea?.(args) ?? Promise.resolve(false),
  grabPickedElementPresent: (args) =>
    window.api.browser.grabPickedElementPresent?.(args) ?? Promise.resolve(null),
  setGrabMode: (args) => window.api.browser.setGrabMode(args),
  awaitGrabSelection: (args) => window.api.browser.awaitGrabSelection(args),
  cancelGrab: (args) => window.api.browser.cancelGrab(args),
  captureSelectionScreenshot: (args) => window.api.browser.captureSelectionScreenshot(args),
  extractHoverPayload: (args) => window.api.browser.extractHoverPayload(args),
  setAnnotationViewportBridge: (args) => window.api.browser.setAnnotationViewportBridge(args),
  // Main forwards the chords a focused local guest swallows.
  onGrabModeToggle: (callback) => window.api.browser.onGrabModeToggle(callback),
  onGrabActionShortcut: (callback) => window.api.browser.onGrabActionShortcut(callback)
}
