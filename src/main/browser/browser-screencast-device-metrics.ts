import type { Debugger, WebContents } from 'electron'
import { sharedPromiseSettlementWaiters } from '../../shared/promise-settlement-waiters'
import { runDebuggerCommandWithTimeout } from './browser-screencast-debugger-command'
import {
  readGuestDeviceMetricsEpoch,
  sendGuestCdpCommand,
  sendGuestViewportMetrics
} from './guest-cdp-command'
import type { BrowserScreencastViewport } from './browser-screencast-stream-types'
import { positiveInteger, positiveNumber } from './browser-screencast-viewport-fit'

type DeviceMetrics = { width: number; height: number; deviceScaleFactor: number; mobile: boolean }

function metricsFor(viewport: BrowserScreencastViewport): DeviceMetrics | null {
  const width = positiveInteger(viewport.viewportWidth)
  const height = positiveInteger(viewport.viewportHeight)
  return width && height
    ? {
        width,
        height,
        deviceScaleFactor: positiveNumber(viewport.deviceScaleFactor) ?? 1,
        mobile: viewport.mobile === true
      }
    : null
}

export type BrowserScreencastDeviceMetrics = ReturnType<typeof createBrowserScreencastDeviceMetrics>

export function createBrowserScreencastDeviceMetrics(webContents: WebContents, dbg: Debugger) {
  let overridden = false
  let mobileEmulated = false
  let applied: { metrics: DeviceMetrics; epoch: number } | null = null
  let documentEpoch = 0
  const invalidate = (): void => {
    documentEpoch += 1
    applied = null
  }
  const watching =
    typeof webContents.on === 'function' && typeof webContents.removeListener === 'function'
  if (watching) {
    webContents.on('did-navigate', invalidate)
    webContents.on('render-process-gone', invalidate)
  }
  const dispose = (): void => {
    invalidate()
    if (watching && !webContents.isDestroyed()) {
      webContents.removeListener('did-navigate', invalidate)
      webContents.removeListener('render-process-gone', invalidate)
    }
  }
  const clear = async (): Promise<boolean> => {
    invalidate()
    if (!webContents.isDestroyed() && dbg.isAttached()) {
      const expectedEpoch = readGuestDeviceMetricsEpoch(webContents) + 1
      const pending = sendGuestCdpCommand(webContents, 'Emulation.clearDeviceMetricsOverride', {})
      await runDebuggerCommandWithTimeout('Emulation.clearDeviceMetricsOverride', () => pending)
      if (readGuestDeviceMetricsEpoch(webContents) !== expectedEpoch) {
        return false
      }
    }
    overridden = false
    mobileEmulated = false
    return true
  }
  const matches = (metrics: DeviceMetrics): boolean => {
    const current = applied?.metrics
    return (
      current != null &&
      applied?.epoch === readGuestDeviceMetricsEpoch(webContents) &&
      metrics.width === current.width &&
      metrics.height === current.height &&
      metrics.deviceScaleFactor === current.deviceScaleFactor &&
      metrics.mobile === current.mobile
    )
  }
  return {
    apply: async (viewport: BrowserScreencastViewport): Promise<boolean> => {
      const metrics = metricsFor(viewport)
      if (!metrics) {
        return !overridden || clear()
      }
      if (matches(metrics)) {
        return true
      }
      const before = documentEpoch
      const epoch = await sharedPromiseSettlementWaiters(
        sendGuestViewportMetrics(webContents, metrics, {
          width: metrics.width,
          height: metrics.height
        })
      ).wait({
        timeoutMs: 8500,
        createTimeoutError: () => new Error('Timed out while applying browser viewport metrics.')
      })
      overridden = true
      mobileEmulated = metrics.mobile
      if (before !== documentEpoch || epoch !== readGuestDeviceMetricsEpoch(webContents)) {
        return false
      }
      applied = { metrics, epoch }
      return true
    },
    clear,
    dispose,
    invalidate,
    isApplied: (viewport: BrowserScreencastViewport): boolean => {
      const metrics = metricsFor(viewport)
      return metrics !== null && matches(metrics)
    },
    isOverridden: () => overridden,
    emulatesMobile: () => mobileEmulated
  }
}
