import { webContents } from 'electron'
import { BrowserError } from '../../browser/browser-error'
import { browserManager } from '../../browser/browser-manager'
import {
  awaitBrowserGrabSelection,
  cancelBrowserGrabMode,
  captureBrowserGrabSelection,
  captureCleanBrowserPage,
  setBrowserGrabMode
} from '../../browser/browser-grab-mode-sequencer'
import { watchBrowserGuestDocument } from '../../browser/watch-browser-guest-document'
import type { BrowserGuestDocumentEvent } from '../../../shared/browser-guest-document-event'
import type { BrowserAnnotationViewportBridgeOptions } from '../../../shared/browser-annotation-viewport-bridge'
import type { BrowserCleanPageCapture } from '../../../shared/browser-grab-clean-capture'
import type { BrowserDomNavDirection } from '../../../shared/browser-dom-navigation'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../shared/remote-runtime-memory-limits'
import type {
  BrowserCaptureSelectionScreenshotResult,
  BrowserExtractHoverResult,
  BrowserGrabRect,
  BrowserGrabLabelAvoidArea,
  BrowserGrabResult,
  BrowserNavigateGrabResult,
  BrowserSetGrabModeResult
} from '../../../shared/browser-grab-types'
import type { BrowserGrabTarget } from '../../../shared/rpc-contract/browser-grab-params'
import type { RuntimeBrowserCommandHost } from './browser-command-contracts'

type ResolveGrabGuest = () => Electron.WebContents | null
type ScopedGrabTarget = BrowserGrabTarget & { requestId?: string }

function admissionKey({ page, worktree, requestId }: ScopedGrabTarget): string | undefined {
  return requestId === undefined ? undefined : JSON.stringify([worktree, page, requestId])
}

export class RuntimeBrowserGrab {
  private readonly pendingAdmissions = new Map<string, AbortController>()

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

  private async admitGrabRequest<T>(
    params: ScopedGrabTarget,
    signal: AbortSignal | undefined,
    cancelled: T,
    run: (signal: AbortSignal | undefined) => Promise<T>
  ): Promise<T> {
    const key = admissionKey(params)
    if (key === undefined) {
      return signal?.aborted ? cancelled : run(signal)
    }
    if (signal?.aborted || this.pendingAdmissions.has(key)) {
      return cancelled
    }
    const admission = new AbortController()
    this.pendingAdmissions.set(key, admission)
    const scopedSignal = signal ? AbortSignal.any([signal, admission.signal]) : admission.signal
    try {
      return await run(scopedSignal)
    } catch (error) {
      if (scopedSignal.aborted) {
        return cancelled
      }
      throw error
    } finally {
      this.pendingAdmissions.delete(key)
    }
  }

  async browserGrabSetMode(
    params: ScopedGrabTarget & { enabled: boolean; paletteKeys?: boolean },
    signal?: AbortSignal
  ): Promise<BrowserSetGrabModeResult> {
    const run = async (scopedSignal?: AbortSignal): Promise<BrowserSetGrabModeResult> => {
      const resolveGuest = await this.resolveGrabGuest(params)
      return setBrowserGrabMode(params.page, params.enabled, resolveGuest, {
        owner: 'runtime',
        requestId: params.requestId,
        paletteKeys: params.paletteKeys,
        signal: scopedSignal
      })
    }
    // A disable names the active arm, so it must be able to retire an in-flight enable.
    if (!params.enabled) {
      const key = admissionKey(params)
      if (key !== undefined) {
        this.pendingAdmissions.get(key)?.abort()
      }
      return run(signal)
    }
    return this.admitGrabRequest<BrowserSetGrabModeResult>(
      params,
      signal,
      { ok: false, reason: 'not-ready' },
      run
    )
  }

  async browserGrabAwait(
    params: ScopedGrabTarget & { opId: string },
    signal?: AbortSignal
  ): Promise<BrowserGrabResult> {
    const resolveGuest = await this.resolveGrabGuest(params)
    const guest = resolveGuest()
    if (!guest) {
      return { opId: params.opId, kind: 'error', reason: 'Guest not ready' }
    }
    return awaitBrowserGrabSelection(params.page, params.opId, guest, {
      owner: 'runtime',
      requestId: params.requestId,
      signal
    })
  }

  async browserGrabCancel(params: ScopedGrabTarget): Promise<{ cancelled: boolean }> {
    const key = admissionKey(params)
    const pending = key === undefined ? undefined : this.pendingAdmissions.get(key)
    pending?.abort()
    try {
      const resolveGuest = await this.resolveGrabGuest(params)
      const cancelled = cancelBrowserGrabMode(
        params.page,
        resolveGuest,
        params.requestId,
        'runtime'
      )
      return { cancelled: pending !== undefined || cancelled }
    } catch (error) {
      if (pending) {
        return { cancelled: true }
      }
      throw error
    }
  }

  async browserGrabCaptureSelection(
    params: BrowserGrabTarget & { rect: BrowserGrabRect; selectionId?: string }
  ): Promise<BrowserCaptureSelectionScreenshotResult> {
    const resolveGuest = await this.resolveGrabGuest(params)
    const guest = resolveGuest()
    if (!guest) {
      return { ok: false, reason: 'Guest not ready' }
    }
    const screenshot = await captureBrowserGrabSelection(
      params.page,
      params.rect,
      guest,
      resolveGuest,
      params.selectionId
    )
    return screenshot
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

  async browserGrabNavigate(
    params: BrowserGrabTarget & { direction: BrowserDomNavDirection }
  ): Promise<BrowserNavigateGrabResult> {
    const resolveGuest = await this.resolveGrabGuest(params)
    const guest = resolveGuest()
    if (!guest) {
      return { ok: false, reason: 'Guest not ready' }
    }
    const payload = await browserManager.extractHoverPayload(params.page, guest, params.direction)
    return payload && resolveGuest()
      ? { ok: true, payload }
      : { ok: false, reason: 'No element to navigate' }
  }

  async browserGrabPickedPresent(
    params: BrowserGrabTarget & { selectionId: string }
  ): Promise<boolean | null> {
    try {
      const resolveGuest = await this.resolveGrabGuest(params)
      const guest = resolveGuest()
      return guest
        ? browserManager.isGrabPickedElementPresent(params.page, params.selectionId, guest)
        : null
    } catch (error) {
      if (error instanceof BrowserError && error.code === 'browser_tab_not_found') {
        return null
      }
      throw error
    }
  }

  async browserGrabCaptureClean(
    params: BrowserGrabTarget & { requestId: string },
    signal?: AbortSignal
  ): Promise<BrowserCleanPageCapture | null> {
    return this.admitGrabRequest<BrowserCleanPageCapture | null>(
      params,
      signal,
      null,
      async (scopedSignal) => {
        const resolveGuest = await this.resolveGrabGuest(params)
        return captureCleanBrowserPage(params.page, resolveGuest, {
          owner: 'runtime',
          requestId: params.requestId,
          signal: scopedSignal,
          // Leave room for the RPC envelope and dimensions.
          maxDataUrlLength: REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES - 4096
        })
      }
    )
  }

  async browserGrabLabelAvoidArea(
    params: BrowserGrabTarget & { area: BrowserGrabLabelAvoidArea | null }
  ): Promise<boolean> {
    const resolveGuest = await this.resolveGrabGuest(params)
    const guest = resolveGuest()
    return guest ? browserManager.setGrabLabelAvoidArea(guest, params.page, params.area) : false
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
