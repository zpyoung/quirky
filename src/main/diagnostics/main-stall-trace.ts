import { loadavg } from 'node:os'
import { hasActiveTraceSink, startSpan } from '../observability/tracer'
import { subscribeSystemPowerLifecycle } from '../system-power-lifecycle'

const ACTIVE_TICK_MS = 500
const IDLE_TICK_MS = 2_000
const IDLE_AFTER_MS = 30_000
const WINDOW_MS = 60_000
const REPORT_GAP_MS = 100
const STALL_GAP_MS = 250

export type MainStallWindow = {
  windowMs: number
  maxGapMs: number
  maxGapCpuMs: number
  cpuMs: number
  stalls: number
  stalledMs: number
  idleTickMaxCpuMs: number
}

function emptyWindow(): MainStallWindow {
  return {
    windowMs: 0,
    maxGapMs: 0,
    maxGapCpuMs: 0,
    cpuMs: 0,
    stalls: 0,
    stalledMs: 0,
    idleTickMaxCpuMs: 0
  }
}

export function createMainStallSampler(
  startedAt: number,
  startedCpuMs: number,
  report: (window: MainStallWindow) => void
) {
  let lastTick = startedAt
  let lastCpuMs = startedCpuMs
  let windowStart = startedAt
  let lastBusy = startedAt
  let interval = ACTIVE_TICK_MS
  let window = emptyWindow()
  return {
    tick(now: number, cpuMs: number): number {
      const elapsedMs = now - lastTick
      const gapMs = Math.max(0, elapsedMs - interval)
      const tickCpuMs = Math.max(0, cpuMs - lastCpuMs)
      lastTick = now
      lastCpuMs = cpuMs
      // A long gap can be missed sleep or suspension; the watchdog owns that timescale.
      if (elapsedMs < WINDOW_MS) {
        window.cpuMs += tickCpuMs
        if (interval === IDLE_TICK_MS) {
          window.idleTickMaxCpuMs = Math.max(window.idleTickMaxCpuMs, tickCpuMs)
        }
        if (gapMs > window.maxGapMs) {
          window.maxGapMs = gapMs
          window.maxGapCpuMs = tickCpuMs
        }
        if (gapMs >= STALL_GAP_MS) {
          window.stalls++
          window.stalledMs += gapMs
        }
        if (gapMs >= REPORT_GAP_MS || tickCpuMs >= elapsedMs * 0.01) {
          lastBusy = now
        }
      }
      if (now - windowStart >= WINDOW_MS) {
        window.windowMs = now - windowStart
        if (Math.max(window.maxGapMs, window.idleTickMaxCpuMs) >= REPORT_GAP_MS) {
          report(window)
        }
        window = emptyWindow()
        windowStart = now
      }
      interval = now - lastBusy >= IDLE_AFTER_MS ? IDLE_TICK_MS : ACTIVE_TICK_MS
      return interval
    },
    resume(now: number, cpuMs: number): void {
      lastTick = now
      lastCpuMs = cpuMs
      lastBusy = now
      interval = ACTIVE_TICK_MS
    }
  }
}

function mainCpuMs(): number {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1_000
}

export function startMainStallTrace(): (() => void) | undefined {
  if (!hasActiveTraceSink()) {
    return
  }
  const sampler = createMainStallSampler(performance.now(), mainCpuMs(), (window) => {
    startSpan('eventLoop.stalls', {
      attributes: {
        'eventLoop.process': 'main',
        'eventLoop.windowMs': Math.round(window.windowMs),
        'eventLoop.cpuMs': Math.round(window.cpuMs),
        'eventLoop.maxGapMs': Math.round(window.maxGapMs),
        'eventLoop.maxGapCpuMs': Math.round(window.maxGapCpuMs),
        'eventLoop.stallsSeen': window.stalls,
        'eventLoop.stalledMsSeen': Math.round(window.stalledMs),
        'eventLoop.idleTickMaxCpuMs': Math.round(window.idleTickMaxCpuMs),
        'host.loadAvg1m': loadavg()[0]
      }
    }).end()
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const schedule = (delay: number): void => {
    timer = setTimeout(() => {
      schedule(sampler.tick(performance.now(), mainCpuMs()))
    }, delay).unref()
  }
  const unsubscribe = subscribeSystemPowerLifecycle({
    onSuspend: () => clearTimeout(timer),
    onResume: () => {
      clearTimeout(timer)
      sampler.resume(performance.now(), mainCpuMs())
      schedule(ACTIVE_TICK_MS)
    }
  })
  return () => {
    unsubscribe()
    clearTimeout(timer)
  }
}
