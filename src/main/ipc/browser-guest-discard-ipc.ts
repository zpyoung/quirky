import { app, ipcMain, webContents } from 'electron'
import { browserManager } from '../browser/browser-manager'
import { readBrowserGuestDiscardBlock } from '../browser/browser-guest-discard-protection'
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
  BrowserGuestIdleDiscardRequest,
  BrowserClientGuestWakeRequest,
  BrowserGuestVisibilityReport
} from '../../shared/browser-guest-discard-protection'
import type { GlobalSettings } from '../../shared/global-settings-types'
import { isTrustedBrowserMainFrame, isTrustedBrowserRenderer } from './browser-renderer-trust'
import {
  discardPairedRuntimeBrowserClientGuest,
  wakePairedRuntimeBrowserClientGuest
} from '../browser/paired-runtime-browser-client-host-runtime'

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
const qualifyMemorySaver =
  !app.isPackaged && process.env.QUIRKY_E2E_PAIRED_GUEST_MEMORY_SAVER === '1'
let qualificationLines = 0
function traceQualification(stage: string, detail: unknown): void {
  if (qualifyMemorySaver && qualificationLines++ < 64) {
    console.warn('[paired-memory-saver]', stage, detail)
  }
}

export function getBrowserPageIdleDiscard(): ReturnType<typeof createBrowserPageIdleDiscard> {
  scheduler ??= createBrowserPageIdleDiscard({
    now: () => getSystemAwakeClock().now(),
    awake: () => getSystemPowerState() === 'awake',
    memoryLevel: () => readSystemMemoryLevel(),
    canFree: (browserPageId, guestId) => {
      const guest = webContents.fromId(guestId)
      const block =
        browserManager.getGuestWebContentsId(browserPageId) !== guestId
          ? 'unregistered'
          : !guest
            ? 'gone'
            : browserManager.isAgentLedGuest(guestId)
              ? 'agent-led'
              : readBrowserGuestDiscardBlock(guest, {
                  devToolsActive: browserManager.isGuestDevToolsActive(guest)
                })
      traceQualification('main-preflight', { guestId, block })
      return block === null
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
  const apply = (): void => {
    const settings = store.getSettings()
    const policy = readBrowserMemorySaverPolicy(settings)
    if (qualifyMemorySaver && settings?.browserMemorySaverHours === 1) {
      policy.idleMs = 3_000
    }
    traceQualification('policy', { ...policy, awake: getSystemPowerState() === 'awake' })
    idleDiscard.configure(policy)
  }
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
  const observedGuests = new WeakSet<Electron.WebContents>()
  ipcMain.removeAllListeners('browser:reportGuestVisibility')
  ipcMain.on('browser:reportGuestVisibility', (event, report: BrowserGuestVisibilityReport) => {
    if (
      !isTrustedBrowserMainFrame(event) ||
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
      traceQualification('report-unregistered', { guestId: report.webContentsId })
      return
    }
    if (!observedGuests.has(guest)) {
      observedGuests.add(guest)
      const { browserPageId, webContentsId } = report
      guest.once('destroyed', () => idleDiscard.close(browserPageId, webContentsId))
    }
    const changed = idleDiscard.report(report, event.sender.id, (request) => {
      traceQualification('due', { guestId: request.webContentsId, generation: request.generation })
      if (!event.sender.isDestroyed()) {
        event.sender.send('browser:guestIdleDiscardDue', request)
      }
    })
    if (changed) {
      traceQualification('visibility', {
        guestId: report.webContentsId,
        generation: report.generation,
        visible: report.visible,
        now: getSystemAwakeClock().now()
      })
      setBrowserGuestSemanticVisibility(guest, report.visible)
    }
  })
  ipcMain.removeAllListeners('browser:refuseGuestIdleDiscard')
  ipcMain.on('browser:refuseGuestIdleDiscard', (event, request: BrowserGuestIdleDiscardRequest) => {
    if (
      isTrustedBrowserRenderer(event.sender) &&
      typeof request?.browserPageId === 'string' &&
      typeof request.webContentsId === 'number' &&
      request.policyToken?.rendererId === event.sender.id
    ) {
      traceQualification('refused', { guestId: request.webContentsId })
      idleDiscard.refuse(request.browserPageId, request.webContentsId, request.policyToken)
    }
  })
  ipcMain.removeHandler('browser:discardClientGuest')
  ipcMain.handle(
    'browser:discardClientGuest',
    (event, environmentId: string, request: BrowserGuestIdleDiscardRequest) => {
      if (
        !isTrustedBrowserMainFrame(event) ||
        typeof environmentId !== 'string' ||
        typeof request?.browserPageId !== 'string' ||
        request.visible !== false ||
        !Number.isSafeInteger(request.webContentsId) ||
        request.policyToken?.rendererId !== event.sender.id ||
        request.policyToken.generation !== request.generation
      ) {
        return false
      }
      const guest = resolveRegisteredGuest(
        request.browserPageId,
        request.webContentsId,
        event.sender.id
      )
      const accepted =
        guest !== null &&
        idleDiscard.accept(request, () =>
          discardPairedRuntimeBrowserClientGuest(environmentId, request.browserPageId, guest)
        )
      traceQualification('commit', { guestId: request.webContentsId, accepted })
      return accepted
    }
  )
  ipcMain.removeHandler('browser:wakeClientGuest')
  ipcMain.handle(
    'browser:wakeClientGuest',
    async (event, request: BrowserClientGuestWakeRequest) => {
      if (
        !isTrustedBrowserMainFrame(event) ||
        typeof request?.environmentId !== 'string' ||
        typeof request.browserPageId !== 'string' ||
        !Number.isSafeInteger(request.pageHostGeneration) ||
        request.pageHostGeneration < 1
      ) {
        return false
      }
      return wakePairedRuntimeBrowserClientGuest(
        request.environmentId,
        request.browserPageId,
        request.pageHostGeneration,
        event.sender.id
      )
    }
  )
}
