import { ipcMain, webContents } from 'electron'
import { browserManager } from '../browser/browser-manager'
import {
  holdsUnrestorableBrowserGuestState,
  readBrowserGuestDiscardBlock
} from '../browser/browser-guest-discard-protection'
import { setBrowserGuestSemanticVisibility } from '../browser/browser-guest-visibility-state'
import { createBrowserPageIdleDiscard } from '../browser/browser-page-idle-discard'
import { isWorkspaceDocPageId } from '../browser/doc-preview-guest-policy'
import { readSystemMemoryLevel } from '../memory/system-memory-pressure'
import { getSystemAwakeClock } from '../system-awake-clock'
import { getSystemPowerState, subscribeSystemPowerLifecycle } from '../system-power-lifecycle'
import {
  readBrowserMemorySaverPolicy,
  type BrowserMemorySaverGlobalSettings
} from '../../shared/browser-memory-saver'
import type {
  BrowserGuestIdentity,
  BrowserGuestIdleDiscardRequest,
  BrowserGuestVisibilityReport
} from '../../shared/browser-guest-discard-protection'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { isTrustedBrowserRenderer } from './browser-renderer-trust'

export type BrowserMemorySaverSettingsSource = {
  getSettings: () => BrowserMemorySaverGlobalSettings | undefined
  onSettingsChanged?: (listener: (updates: Partial<GlobalSettings>) => void) => () => void
}

function resolveRegisteredGuest(
  browserPageId: string,
  webContentsId: number,
  rendererId: number
): Electron.WebContents | null {
  if (browserManager.getGuestWebContentsId(browserPageId) !== webContentsId) {
    return null
  }
  const context = browserManager.getRendererContextForGuest(webContentsId)
  if (context?.renderer.id !== rendererId) {
    return null
  }
  const guest = webContents.fromId(webContentsId)
  return guest && !guest.isDestroyed() ? guest : null
}

let scheduler: ReturnType<typeof createBrowserPageIdleDiscard> | undefined
export function getBrowserPageIdleDiscard(): ReturnType<typeof createBrowserPageIdleDiscard> {
  scheduler ??= createBrowserPageIdleDiscard({
    now: () => getSystemAwakeClock().now(),
    awake: () => getSystemPowerState() === 'awake',
    memoryLevel: () => readSystemMemoryLevel(),
    canFree: (browserPageId, guestId) => {
      const guest = webContents.fromId(guestId)
      return (
        browserManager.getGuestWebContentsId(browserPageId) === guestId &&
        guest !== undefined &&
        readBrowserGuestDiscardBlock(guest, {
          devToolsActive: browserManager.isGuestDevToolsActive(guest)
        }) === null
      )
    }
  })
  return scheduler
}

/** Closes a page's idle episode once its guest is unregistered, freed or closed. */
export function closeBrowserPageIdleEpisode(browserPageId: string): void {
  scheduler?.close(browserPageId)
}

let stopMemorySaverSync: (() => void) | undefined
/** Applies Settings > Browser > Memory Saver now and on every change, without a restart. */
export function syncBrowserMemorySaverPolicy(store: BrowserMemorySaverSettingsSource): void {
  stopMemorySaverSync?.()
  const idleDiscard = getBrowserPageIdleDiscard()
  const apply = (): void => idleDiscard.configure(readBrowserMemorySaverPolicy(store.getSettings()))
  apply()
  const stopSettings = store.onSettingsChanged?.((updates) => {
    if ('browserGuestWorktreeRetentionBudget' in updates || 'browserMemorySaverHours' in updates) {
      apply()
    }
  })
  const stopPower = subscribeSystemPowerLifecycle({
    onSuspend: () => {},
    onResume: () => idleDiscard.wake()
  })
  stopMemorySaverSync = () => {
    stopSettings?.()
    stopPower()
  }
}

export function registerBrowserGuestDiscardHandlers(): void {
  const idleDiscard = getBrowserPageIdleDiscard()
  ipcMain.removeAllListeners('browser:reportGuestVisibility')
  ipcMain.on('browser:reportGuestVisibility', (event, report: BrowserGuestVisibilityReport) => {
    if (
      !isTrustedBrowserRenderer(event.sender) ||
      typeof report?.browserPageId !== 'string' ||
      isWorkspaceDocPageId(report.browserPageId) ||
      typeof report.webContentsId !== 'number' ||
      !Number.isSafeInteger(report.generation) ||
      (report.visible !== null && typeof report.visible !== 'boolean')
    ) {
      return
    }
    const guest = resolveRegisteredGuest(
      report.browserPageId,
      report.webContentsId,
      event.sender.id
    )
    if (!guest) {
      return
    }
    setBrowserGuestSemanticVisibility(guest, report.visible)
    idleDiscard.report(report, event.sender.id, (request) => {
      if (!event.sender.isDestroyed()) {
        event.sender.send('browser:guestIdleDiscardDue', request)
      }
    })
  })
  ipcMain.removeAllListeners('browser:refuseGuestIdleDiscard')
  ipcMain.on('browser:refuseGuestIdleDiscard', (event, request: BrowserGuestIdleDiscardRequest) => {
    if (
      isTrustedBrowserRenderer(event.sender) &&
      typeof request?.browserPageId === 'string' &&
      typeof request.webContentsId === 'number' &&
      request.policyToken?.rendererId === event.sender.id
    ) {
      idleDiscard.refuse(request.browserPageId, request.webContentsId, request.policyToken)
    }
  })
  ipcMain.removeHandler('browser:listEvictionProtectedGuests')
  ipcMain.handle(
    'browser:listEvictionProtectedGuests',
    (event, guests: BrowserGuestIdentity[]): string[] => {
      if (!isTrustedBrowserRenderer(event.sender)) {
        // An empty list would let the caller destroy the guests.
        throw new Error('Untrusted browser renderer')
      }
      return guests
        .filter(({ browserPageId, webContentsId }) => {
          const guest = resolveRegisteredGuest(browserPageId, webContentsId, event.sender.id)
          return (
            guest !== null &&
            holdsUnrestorableBrowserGuestState(guest, {
              devToolsActive: browserManager.isGuestDevToolsActive(guest)
            })
          )
        })
        .map(({ browserPageId }) => browserPageId)
    }
  )
}
