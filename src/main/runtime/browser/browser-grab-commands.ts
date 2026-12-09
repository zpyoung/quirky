import { webContents } from 'electron'
import { BrowserError } from '../../browser/browser-error'
import { browserManager } from '../../browser/browser-manager'
import { setBrowserGrabMode } from '../../browser/browser-grab-mode-sequencer'
import { watchBrowserGuestDocument } from '../../browser/watch-browser-guest-document'
import type { BrowserGuestDocumentEvent } from '../../../shared/browser-guest-document-event'
import type { BrowserAnnotationViewportBridgeOptions } from '../../../shared/browser-annotation-viewport-bridge'
import type {
  BrowserCaptureSelectionScreenshotResult,
  BrowserExtractHoverResult,
  BrowserGrabRect,
  BrowserGrabResult,
  BrowserSetGrabModeResult
} from '../../../shared/browser-grab-types'
import type { BrowserGrabTarget } from '../../../shared/rpc-contract/browser-grab-params'
import type { RuntimeBrowserCommandHost } from './browser-command-contracts'

type ResolveGrabGuest = () => Electron.WebContents | null

export class RuntimeBrowserGrab {
  constructor(
    private readonly host: Pick<
      RuntimeBrowserCommandHost,
      'getRuntimeBrowserPageRegistry' | 'resolveBrowserWorkspace'
    >
  ) {}

  private async resolveGrabGuest({ page, worktree }: BrowserGrabTarget): Promise<ResolveGrabGuest> {
    const { id: worktreeId } = await this.host.resolveBrowserWorkspace(worktree)
    const clientPages = this.host.getRuntimeBrowserPageRegistry()
    const clientPage = clientPages.getPage(page)
    if (clientPage?.workspaceId === worktreeId) {
      throw new BrowserError(
        'browser_error',
        'Client-hosted browser pages run element selection on the desktop that draws them.'
      )
    }

    // Grab must not wake a missing guest or fall back to the active page.
    const guestId =
      !clientPage && browserManager.getWorktreeIdForTab(page) === worktreeId
        ? browserManager.getGuestWebContentsId(page)
        : null
    const guest = guestId === null ? null : webContents.fromId(guestId)
    if (!guest || guest.isDestroyed()) {
      throw new BrowserError(
        'browser_tab_not_found',
        `Browser page ${page} was not found in this worktree`
      )
    }

    // A queued operation must not land on a replacement guest in the same tab.
    return () =>
      browserManager.getGuestWebContentsId(page) === guestId &&
      browserManager.getWorktreeIdForTab(page) === worktreeId &&
      !clientPages.getPage(page) &&
      !guest.isDestroyed()
        ? guest
        : null
  }

  async browserGrabSetMode(
    params: BrowserGrabTarget & { enabled: boolean }
  ): Promise<BrowserSetGrabModeResult> {
    const resolveGuest = await this.resolveGrabGuest(params)
    if (!resolveGuest()) {
      return params.enabled ? { ok: false, reason: 'not-ready' } : { ok: true }
    }
    return setBrowserGrabMode(params.page, params.enabled, resolveGuest)
  }

  async browserGrabAwait(
    params: BrowserGrabTarget & { opId: string },
    signal?: AbortSignal
  ): Promise<BrowserGrabResult> {
    const resolveGuest = await this.resolveGrabGuest(params)
    const guest = resolveGuest()
    if (!guest) {
      return { opId: params.opId, kind: 'error', reason: 'Guest not ready' }
    }
    return browserManager.awaitGrabSelection(params.page, params.opId, guest, signal)
  }

  async browserGrabCancel(params: BrowserGrabTarget): Promise<{ cancelled: boolean }> {
    const resolveGuest = await this.resolveGrabGuest(params)
    if (!resolveGuest()) {
      return { cancelled: false }
    }
    browserManager.cancelGrabOp(params.page, 'user')
    return { cancelled: true }
  }

  async browserGrabCaptureSelection(
    params: BrowserGrabTarget & { rect: BrowserGrabRect }
  ): Promise<BrowserCaptureSelectionScreenshotResult> {
    const resolveGuest = await this.resolveGrabGuest(params)
    const guest = resolveGuest()
    if (!guest) {
      return { ok: false, reason: 'Guest not ready' }
    }
    const screenshot = await browserManager.captureSelectionScreenshot(
      params.page,
      params.rect,
      guest
    )
    return screenshot && resolveGuest()
      ? { ok: true, screenshot }
      : { ok: false, reason: 'Screenshot capture failed' }
  }

  async browserGrabExtractHover(params: BrowserGrabTarget): Promise<BrowserExtractHoverResult> {
    const resolveGuest = await this.resolveGrabGuest(params)
    const guest = resolveGuest()
    if (!guest) {
      return { ok: false, reason: 'Guest not ready' }
    }
    const payload = await browserManager.extractHoverPayload(params.page, guest)
    return payload && resolveGuest()
      ? { ok: true, payload }
      : { ok: false, reason: 'No element hovered' }
  }

  async browserGrabViewportBridge(
    params: BrowserGrabTarget & BrowserAnnotationViewportBridgeOptions
  ): Promise<{ applied: boolean }> {
    const resolveGuest = await this.resolveGrabGuest(params)
    if (!resolveGuest()) {
      return { applied: false }
    }
    const applied = await browserManager.setAnnotationViewportBridge(
      params.page,
      params,
      resolveGuest
    )
    return { applied }
  }

  async browserGrabWatch(
    params: BrowserGrabTarget,
    emit: (event: BrowserGuestDocumentEvent) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const resolveGuest = await this.resolveGrabGuest(params)
    const guest = resolveGuest()
    if (!guest) {
      emit({ type: 'end' })
      return
    }
    await watchBrowserGuestDocument(guest, emit, signal, () => resolveGuest() !== null)
  }
}
