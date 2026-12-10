import { randomUUID } from 'node:crypto'
import { webContents } from 'electron'
import { buildGuestOverlayScript } from './grab-guest-script'
import { clampGrabPayload } from './browser-grab-payload'
import {
  captureCleanDocumentPage,
  captureSelectionScreenshot as captureGrabSelectionScreenshot
} from './browser-grab-screenshot'
import { subscribeToGrabDocumentEnd } from './browser-grab-session-controller'
import { setupGrabActionForwarding, type GrabActionKey } from './browser-guest-grab-shortcuts'
import type { BrowserCleanPageCapture } from '../../shared/browser-grab-clean-capture'
import type { BrowserDomNavDirection } from '../../shared/browser-dom-navigation'
import type { BrowserGrabLabelAvoidArea } from '../../shared/browser-grab-types'
import { getWorkspaceDocPageGuest } from './doc-preview-guest-policy'
import type {
  BrowserGrabCancelReason,
  BrowserGrabResult,
  BrowserGrabRect,
  BrowserGrabPayload,
  BrowserGrabScreenshot
} from './browser-manager-types'
import { BrowserManagerViewport } from './browser-manager-viewport'

type GrabPickerOptions = {
  scoped?: boolean
  paletteKeys?: boolean
  onShortcut?: (key: GrabActionKey) => void
  onRetired?: () => void
}

type GrabPicker = {
  id: string
  guest: Electron.WebContents
  ready: boolean
  paletteKeys: boolean
  scoped: boolean
  waitGeneration: number
  stopDocument: () => void
  stopKeys: (() => void) | null
  onRetired?: () => void
}

export abstract class BrowserManagerGrab extends BrowserManagerViewport {
  private readonly grabPickers = new Map<string, GrabPicker>()
  private readonly labelAreas = new WeakMap<Electron.WebContents, BrowserGrabLabelAvoidArea>()

  /** Validate that the sender owns browserTabId; returns the guest WebContents or null. */
  /**
   * The guest a request from `senderWebContentsId` may act on, across both halves of the page
   * registry. This is the only door taught about workspace-document guests: they are kept out of
   * the browsing maps entirely, so page management, agent commands, download routing and
   * certificate attribution all miss them without a guard of their own — and a reader who opens a
   * tool on the document in front of them still gets an answer.
   */
  getAuthorizedGuest(
    browserTabId: string,
    senderWebContentsId: number
  ): Electron.WebContents | null {
    const docGuest = getWorkspaceDocPageGuest(browserTabId, senderWebContentsId)
    if (docGuest) {
      return docGuest
    }
    const registeredRenderer = this.rendererWebContentsIdByTabId.get(browserTabId)
    if (registeredRenderer == null || registeredRenderer !== senderWebContentsId) {
      return null
    }
    const guestId = this.webContentsIdByTabId.get(browserTabId)
    if (guestId == null) {
      return null
    }
    const guest = webContents.fromId(guestId)
    if (!guest || guest.isDestroyed()) {
      // Why: a stale guest must clear every per-tab registry entry, not just the WebContents maps.
      this.unregisterGuest(browserTabId)
      return null
    }
    return guest
  }

  /** Returns true if a grab operation is currently active for this tab. */
  hasActiveGrabOp(browserTabId: string): boolean {
    return this.grabSessionController.hasActiveGrabOp(browserTabId)
  }

  hasGrabPicker(browserTabId: string, guest: Electron.WebContents): boolean {
    const picker = this.grabPickers.get(browserTabId)
    return picker?.guest === guest && picker.ready
  }

  protected hasGrabPalette(browserTabId: string, guest: Electron.WebContents): boolean {
    const picker = this.grabPickers.get(browserTabId)
    return picker?.guest === guest && picker.ready && picker.paletteKeys
  }

  async setGrabMode(
    browserTabId: string,
    enabled: boolean,
    guest: Electron.WebContents,
    options: GrabPickerOptions = {}
  ): Promise<boolean> {
    const previous = this.grabPickers.get(browserTabId)
    this.dropGrabPicker(browserTabId, 'user', false)
    if (!enabled) {
      // A clean acknowledgement waits for the guest to remove its overlay, not just the waiter.
      if (previous && previous.guest !== guest) {
        this.removeGrabOverlay(previous.guest, previous.id)
      }
      try {
        return (await guest.executeJavaScript(buildGuestOverlayScript('teardown'))) === true
      } catch {
        return false
      }
    }
    if (previous && previous.guest !== guest) {
      this.removeGrabOverlay(previous.guest, previous.id)
    }
    const id = randomUUID()
    const { onShortcut, paletteKeys = false, scoped = false } = options
    const picker: GrabPicker = {
      id,
      guest,
      ready: false,
      paletteKeys,
      scoped,
      waitGeneration: 0,
      stopKeys: null,
      onRetired: options.onRetired,
      stopDocument: subscribeToGrabDocumentEnd(guest, (reason) => {
        if (this.grabPickers.get(browserTabId) === picker) {
          this.cancelGrabOp(browserTabId, reason)
        }
      })
    }
    this.grabPickers.set(browserTabId, picker)
    try {
      const armed = await guest.executeJavaScript(
        buildGuestOverlayScript('arm', {
          pickerId: id,
          area: this.labelAreas.get(guest),
          scoped,
          paletteKeys
        })
      )
      if (this.grabPickers.get(browserTabId) !== picker) {
        this.removeGrabOverlay(guest, id)
        return false
      }
      if (armed === true) {
        picker.ready = true
        if (onShortcut) {
          picker.stopKeys = setupGrabActionForwarding({
            guest,
            paletteKeys,
            send: onShortcut,
            confirm: (additive) => {
              if (!this.hasActiveGrabOp(browserTabId)) {
                return false
              }
              void guest
                .executeJavaScript(
                  buildGuestOverlayScript('confirm', {
                    pickerId: id,
                    additive
                  })
                )
                .catch(() => {})
              return true
            }
          })
        }
        return true
      }
    } catch {}
    if (this.grabPickers.get(browserTabId) === picker) {
      this.cancelGrabOp(browserTabId, 'user')
    }
    return false
  }

  async awaitGrabSelection(
    browserTabId: string,
    opId: string,
    guest: Electron.WebContents,
    signal?: AbortSignal
  ): Promise<BrowserGrabResult> {
    if (signal?.aborted) {
      return { opId, kind: 'cancelled', reason: 'user' }
    }
    const candidate = this.grabPickers.get(browserTabId)
    const picker = candidate?.guest === guest ? candidate : undefined
    const generation = picker ? ++picker.waitGeneration : undefined
    const result = await this.grabSessionController.awaitGrabSelection(
      browserTabId,
      opId,
      guest,
      signal,
      picker?.id
    )
    if (result.kind === 'cancelled' || result.kind === 'error') {
      // A stale wait can neither tear down a new picker nor stop its forwarded keys.
      if (
        picker &&
        this.grabPickers.get(browserTabId) === picker &&
        generation === picker.waitGeneration
      ) {
        this.dropGrabPicker(browserTabId, 'user', true)
      } else if (
        !picker &&
        !this.grabPickers.has(browserTabId) &&
        !this.hasActiveGrabOp(browserTabId)
      ) {
        this.removeGrabOverlay(guest)
      }
    }
    return result
  }

  cancelGrabOp(browserTabId: string, reason: BrowserGrabCancelReason, opId?: string): void {
    if (opId !== undefined) {
      this.grabSessionController.cancelGrabOp(browserTabId, reason, opId)
    } else {
      this.dropGrabPicker(browserTabId, reason, true)
    }
  }

  private dropGrabPicker(
    browserTabId: string,
    reason: BrowserGrabCancelReason,
    teardown: boolean
  ): void {
    this.grabSessionController.cancelGrabOp(browserTabId, reason)
    const picker = this.grabPickers.get(browserTabId)
    if (!picker) {
      return
    }
    this.grabPickers.delete(browserTabId)
    picker.stopDocument()
    if (picker.ready) {
      picker.onRetired?.()
    }
    picker.stopKeys?.()
    if (teardown) {
      this.removeGrabOverlay(picker.guest, picker.id)
    }
  }

  private removeGrabOverlay(guest: Electron.WebContents, pickerId?: string): void {
    if (!guest.isDestroyed()) {
      void guest
        .executeJavaScript(buildGuestOverlayScript('teardown', { pickerId }))
        .catch(() => {})
    }
  }

  async captureSelectionScreenshot(
    browserTabId: string,
    rect: BrowserGrabRect,
    guest: Electron.WebContents,
    selectionId?: string
  ): Promise<BrowserGrabScreenshot | null> {
    const picker = this.grabPickers.get(browserTabId)
    if (picker?.scoped && selectionId === undefined) {
      return null
    }
    if (selectionId !== undefined && (!picker?.ready || picker.guest !== guest)) {
      return null
    }
    const releasePaint = this.holdPaintForCapture(guest.id)
    try {
      return await captureGrabSelectionScreenshot(
        rect,
        guest,
        selectionId !== undefined && picker ? { pickerId: picker.id, selectionId } : undefined,
        () => this.grabPickers.get(browserTabId) === picker
      )
    } finally {
      releasePaint()
    }
  }

  async captureCleanPage(
    guest: Electron.WebContents,
    isCurrent: () => boolean,
    signal: AbortSignal,
    maxDataUrlLength?: number
  ): Promise<BrowserCleanPageCapture | null> {
    const releasePaint = this.holdPaintForCapture(guest.id)
    try {
      return await captureCleanDocumentPage(guest, isCurrent, signal, maxDataUrlLength)
    } finally {
      releasePaint()
    }
  }

  async isGrabPickedElementPresent(
    browserTabId: string,
    selectionId: string,
    guest: Electron.WebContents
  ): Promise<boolean | null> {
    const picker = this.grabPickers.get(browserTabId)
    if (!picker || picker.guest !== guest) {
      return false
    }
    try {
      const present: unknown = await guest.executeJavaScript(
        buildGuestOverlayScript('present', {
          pickerId: picker.id,
          selectionId
        })
      )
      return this.grabPickers.get(browserTabId) === picker && typeof present === 'boolean'
        ? present
        : null
    } catch {
      return null
    }
  }

  async setGrabLabelAvoidArea(
    guest: Electron.WebContents,
    browserTabId: string,
    area: BrowserGrabLabelAvoidArea | null
  ): Promise<boolean> {
    if (area) {
      this.labelAreas.set(guest, area)
    } else {
      this.labelAreas.delete(guest)
    }
    const picker = this.grabPickers.get(browserTabId)
    if (!picker || picker.guest !== guest) {
      return true
    }
    try {
      return (
        (await guest.executeJavaScript(
          buildGuestOverlayScript('setLabelAvoidArea', { pickerId: picker.id, area })
        )) === true
      )
    } catch {
      return false
    }
  }

  async extractHoverPayload(
    browserTabId: string,
    guest: Electron.WebContents,
    direction?: BrowserDomNavDirection
  ): Promise<BrowserGrabPayload | null> {
    const picker = this.grabPickers.get(browserTabId)
    if (direction !== undefined && (!picker?.ready || picker.guest !== guest)) {
      return null
    }
    try {
      const raw: unknown = await guest.executeJavaScript(
        buildGuestOverlayScript(direction ? 'navigate' : 'extractHover', {
          pickerId: picker?.id,
          direction
        })
      )
      return this.grabPickers.get(browserTabId) === picker ? clampGrabPayload(raw) : null
    } catch {
      return null
    }
  }
}
