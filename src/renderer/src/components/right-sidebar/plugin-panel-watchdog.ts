import {
  PANEL_WATCHDOG_PING_INTERVAL_MS,
  PANEL_WATCHDOG_PONG_TIMEOUT_MS
} from '../../../../shared/plugins/plugin-panel-bridge'
import { getWindowParkVisible, subscribeWindowParkVisibility } from '@/lib/window-park-visibility'

/**
 * Panel responsiveness watchdog: pings the sandboxed frame on an interval
 * and demotes the panel to an errored badge when a pong misses its deadline.
 * The busy-loop guarantee depends on Chromium assigning the sandboxed frame
 * a separate renderer, which the Electron containment test gates explicitly.
 * Pure timer logic keeps deadline behavior deterministic in unit tests.
 */

export type PanelWatchdogOptions = {
  sendPing: (pingId: number) => void
  onUnresponsive: () => void
  isPanelVisible?: () => boolean
  pingIntervalMs?: number
  pongTimeoutMs?: number
}

export type PanelWatchdog = {
  start(): void
  stop(): void
  handlePong(pingId: number): void
}

export function createPanelWatchdog(options: PanelWatchdogOptions): PanelWatchdog {
  const pingIntervalMs = options.pingIntervalMs ?? PANEL_WATCHDOG_PING_INTERVAL_MS
  const pongTimeoutMs = options.pongTimeoutMs ?? PANEL_WATCHDOG_PONG_TIMEOUT_MS
  let pingTimer: ReturnType<typeof setInterval> | null = null
  let deadlineTimer: ReturnType<typeof setTimeout> | null = null
  let nextPingId = 0
  let awaitedPingId: number | null = null
  let active = false
  let generation = 0
  let unsubscribeVisibility: (() => void) | null = null

  const clearDeadline = (): void => {
    if (deadlineTimer) {
      clearTimeout(deadlineTimer)
      deadlineTimer = null
    }
  }

  const isVisible = (): boolean => getWindowParkVisible() && (options.isPanelVisible?.() ?? true)

  const park = (): void => {
    clearDeadline()
    awaitedPingId = null
  }

  const ping = (): void => {
    if (!active) {
      return
    }
    // hidden sandbox renderers can be throttled independently of the host window
    if (!isVisible()) {
      park()
      return
    }
    if (awaitedPingId !== null) {
      return
    }
    awaitedPingId = nextPingId++
    options.sendPing(awaitedPingId)
    const deadlineGeneration = generation
    deadlineTimer = setTimeout(() => {
      if (active && generation === deadlineGeneration && awaitedPingId !== null) {
        if (!isVisible()) {
          park()
          return
        }
        active = false
        if (pingTimer) {
          clearInterval(pingTimer)
          pingTimer = null
        }
        deadlineTimer = null
        awaitedPingId = null
        options.onUnresponsive()
      }
    }, pongTimeoutMs)
  }

  return {
    start() {
      if (active) {
        return
      }
      // React StrictMode intentionally runs effect setup → cleanup → setup.
      // A stopped watchdog must be reusable by the second real setup.
      generation += 1
      active = true
      awaitedPingId = null
      clearDeadline()
      pingTimer = setInterval(ping, pingIntervalMs)
      unsubscribeVisibility?.()
      unsubscribeVisibility = subscribeWindowParkVisibility(() => {
        if (isVisible()) {
          ping()
        } else {
          park()
        }
      })
      ping()
    },
    stop() {
      active = false
      generation += 1
      unsubscribeVisibility?.()
      unsubscribeVisibility = null
      if (pingTimer) {
        clearInterval(pingTimer)
        pingTimer = null
      }
      clearDeadline()
      awaitedPingId = null
    },
    handlePong(pingId) {
      if (active && pingId === awaitedPingId) {
        awaitedPingId = null
        clearDeadline()
      }
    }
  }
}
