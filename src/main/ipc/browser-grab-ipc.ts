import { ipcMain } from 'electron'
import { browserManager } from '../browser/browser-manager'
import { onDocPreviewGrantRevoked } from '../browser/doc-preview-grant-registry'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'
import { waitForNextTabRegistration } from './browser-tab-registration-wait'
import {
  awaitBrowserGrabSelection,
  cancelBrowserGrabMode,
  captureBrowserGrabSelection,
  captureCleanBrowserPage,
  disposeGrabModeStateForPage,
  setBrowserGrabMode
} from '../browser/browser-grab-mode-sequencer'
import { isBrowserDomNavDirection } from '../../shared/browser-dom-navigation'
import { parseGrabLabelAvoidArea } from '../../shared/browser-grab-types'
import type {
  BrowserSetGrabModeArgs,
  BrowserSetGrabModeResult,
  BrowserAwaitGrabSelectionArgs,
  BrowserGrabResult,
  BrowserCancelGrabArgs,
  BrowserCaptureSelectionScreenshotArgs,
  BrowserCaptureSelectionScreenshotResult,
  BrowserExtractHoverArgs,
  BrowserExtractHoverResult,
  BrowserGrabPickedElementPresentArgs,
  BrowserNavigateGrabArgs,
  BrowserNavigateGrabResult,
  BrowserSetGrabLabelAvoidAreaArgs
} from '../../shared/browser-grab-types'
import type {
  BrowserCaptureCleanPageArgs,
  BrowserCleanPageCapture
} from '../../shared/browser-grab-clean-capture'

const GRAB_REGISTRATION_WAIT_MS = 1_000
let disposePreviewGrantSubscription: (() => void) | null = null

function validRequestId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 200
}

export function registerBrowserGrabHandlers(): void {
  disposePreviewGrantSubscription?.()
  disposePreviewGrantSubscription = onDocPreviewGrantRevoked((grant) => {
    browserManager.cancelGrabOp(grant.browserPageId, 'evicted')
    disposeGrabModeStateForPage(grant.browserPageId)
  })
  ipcMain.removeHandler('browser:setGrabMode')
  ipcMain.removeHandler('browser:awaitGrabSelection')
  ipcMain.removeHandler('browser:cancelGrab')
  ipcMain.removeHandler('browser:captureSelectionScreenshot')
  ipcMain.removeHandler('browser:extractHoverPayload')
  ipcMain.removeHandler('browser:navigateGrabSelection')
  ipcMain.removeHandler('browser:captureCleanPage')
  ipcMain.removeHandler('browser:grabPickedElementPresent')
  ipcMain.removeHandler('browser:setGrabLabelAvoidArea')

  ipcMain.handle(
    'browser:setGrabMode',
    async ({ sender }, args: BrowserSetGrabModeArgs): Promise<BrowserSetGrabModeResult> => {
      if (!isTrustedBrowserRenderer(sender)) {
        return { ok: false, reason: 'not-authorized' }
      }
      const { browserPageId, enabled, requestId, paletteKeys } = args
      if (requestId !== undefined && !validRequestId(requestId)) {
        return { ok: false, reason: 'not-ready' }
      }
      const resolveGuest = (): Electron.WebContents | null =>
        browserManager.getAuthorizedGuest(browserPageId, sender.id)
      return setBrowserGrabMode(browserPageId, enabled, resolveGuest, {
        owner: sender.id,
        requestId,
        paletteKeys,
        // Fast file pages can expose tools before guest registration reaches main.
        waitForGuest: (signal) =>
          waitForNextTabRegistration(browserPageId, GRAB_REGISTRATION_WAIT_MS, signal).catch(
            () => {}
          ),
        onShortcut: (key) => {
          if (!sender.isDestroyed() && resolveGuest()) {
            sender.send('browser:grabActionShortcut', { browserPageId, key })
          }
        }
      })
    }
  )

  ipcMain.handle(
    'browser:awaitGrabSelection',
    async ({ sender }, args: BrowserAwaitGrabSelectionArgs): Promise<BrowserGrabResult> => {
      const { browserPageId, opId, requestId } = args
      if (!isTrustedBrowserRenderer(sender)) {
        return { opId, kind: 'error', reason: 'Not authorized' }
      }
      const guest = browserManager.getAuthorizedGuest(browserPageId, sender.id)
      if (!guest) {
        return { opId, kind: 'error', reason: 'Guest not ready' }
      }
      return awaitBrowserGrabSelection(browserPageId, opId, guest, { owner: sender.id, requestId })
    }
  )

  ipcMain.handle(
    'browser:cancelGrab',
    ({ sender }, { browserPageId, requestId }: BrowserCancelGrabArgs): boolean => {
      if (!isTrustedBrowserRenderer(sender)) {
        return false
      }
      return cancelBrowserGrabMode(
        browserPageId,
        () => browserManager.getAuthorizedGuest(browserPageId, sender.id),
        requestId,
        sender.id
      )
    }
  )

  ipcMain.handle(
    'browser:captureSelectionScreenshot',
    async (
      { sender },
      args: BrowserCaptureSelectionScreenshotArgs
    ): Promise<BrowserCaptureSelectionScreenshotResult> => {
      if (!isTrustedBrowserRenderer(sender)) {
        return { ok: false, reason: 'Not authorized' }
      }
      const { browserPageId, rect, selectionId } = args
      const resolveGuest = (): Electron.WebContents | null =>
        browserManager.getAuthorizedGuest(browserPageId, sender.id)
      const guest = resolveGuest()
      if (!guest) {
        return { ok: false, reason: 'Guest not ready' }
      }
      const screenshot = await captureBrowserGrabSelection(
        browserPageId,
        rect,
        guest,
        resolveGuest,
        selectionId
      )
      return screenshot
        ? { ok: true, screenshot }
        : { ok: false, reason: 'Screenshot capture failed' }
    }
  )

  ipcMain.handle(
    'browser:extractHoverPayload',
    async (
      { sender },
      { browserPageId }: BrowserExtractHoverArgs
    ): Promise<BrowserExtractHoverResult> => {
      if (!isTrustedBrowserRenderer(sender)) {
        return { ok: false, reason: 'Not authorized' }
      }
      const guest = browserManager.getAuthorizedGuest(browserPageId, sender.id)
      if (!guest) {
        return { ok: false, reason: 'Guest not ready' }
      }
      const payload = await browserManager.extractHoverPayload(browserPageId, guest)
      return payload ? { ok: true, payload } : { ok: false, reason: 'No element hovered' }
    }
  )

  ipcMain.handle(
    'browser:navigateGrabSelection',
    async (
      { sender },
      { browserPageId, direction }: BrowserNavigateGrabArgs
    ): Promise<BrowserNavigateGrabResult> => {
      if (!isTrustedBrowserRenderer(sender)) {
        return { ok: false, reason: 'Not authorized' }
      }
      if (!isBrowserDomNavDirection(direction)) {
        return { ok: false, reason: 'Invalid direction' }
      }
      const guest = browserManager.getAuthorizedGuest(browserPageId, sender.id)
      if (!guest) {
        return { ok: false, reason: 'Guest not ready' }
      }
      const payload = await browserManager.extractHoverPayload(browserPageId, guest, direction)
      return payload ? { ok: true, payload } : { ok: false, reason: 'No element to navigate' }
    }
  )

  ipcMain.handle(
    'browser:captureCleanPage',
    async (
      { sender },
      { browserPageId, requestId }: BrowserCaptureCleanPageArgs
    ): Promise<BrowserCleanPageCapture | null> => {
      if (!isTrustedBrowserRenderer(sender) || !validRequestId(requestId)) {
        return null
      }
      return captureCleanBrowserPage(
        browserPageId,
        () => browserManager.getAuthorizedGuest(browserPageId, sender.id),
        {
          owner: sender.id,
          requestId
        }
      )
    }
  )

  ipcMain.handle(
    'browser:grabPickedElementPresent',
    async (
      { sender },
      { browserPageId, selectionId }: BrowserGrabPickedElementPresentArgs
    ): Promise<boolean | null> => {
      if (!isTrustedBrowserRenderer(sender) || !validRequestId(selectionId)) {
        return null
      }
      const guest = browserManager.getAuthorizedGuest(browserPageId, sender.id)
      return guest
        ? browserManager.isGrabPickedElementPresent(browserPageId, selectionId, guest)
        : null
    }
  )

  ipcMain.handle(
    'browser:setGrabLabelAvoidArea',
    async (
      { sender },
      { browserPageId, area }: BrowserSetGrabLabelAvoidAreaArgs
    ): Promise<boolean> => {
      const parsed = parseGrabLabelAvoidArea(area)
      if (!isTrustedBrowserRenderer(sender) || parsed === undefined) {
        return false
      }
      const guest = browserManager.getAuthorizedGuest(browserPageId, sender.id)
      return guest ? browserManager.setGrabLabelAvoidArea(guest, browserPageId, parsed) : false
    }
  )
}
