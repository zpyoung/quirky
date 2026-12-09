import { BrowserWindow } from 'electron'
import { isWindowlessLaunch } from '../window/foreground-activation-policy'
import { isMainWindowVisible, onMainWindowBecameVisible } from '../window/main-window-visibility'

const RESYNC_INTERVAL_MS = 10_000
const MAX_RESYNCS_PER_TICK = 8

// One timer across paused roots; rotate the queue to spread renderer refreshes across ticks.
const resyncs = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined
let stopWaitingForShow: (() => void) | undefined

function resyncAndSchedule(): void {
  const count = Math.min(resyncs.size, MAX_RESYNCS_PER_TICK)
  const queue = resyncs.values()
  for (let i = 0; i < count; i++) {
    const next = queue.next()
    if (next.done) {
      break
    }
    resyncs.delete(next.value)
    resyncs.add(next.value)
    next.value()
  }
  schedule()
}

function schedule(): void {
  if (resyncs.size === 0 || timer || stopWaitingForShow) {
    return
  }
  timer = setTimeout(() => {
    timer = undefined
    const windows = BrowserWindow.getAllWindows()
    // Windowless launches have no show signal to wait for.
    if (windows.length > 0 && !windows.some(isMainWindowVisible) && !isWindowlessLaunch()) {
      stopWaitingForShow = onMainWindowBecameVisible(() => {
        stopWaitingForShow?.()
        stopWaitingForShow = undefined
        resyncAndSchedule()
      })
      return
    }
    resyncAndSchedule()
  }, RESYNC_INTERVAL_MS)
  timer.unref?.()
}

export function startCrashFuseResync(resync: () => void): () => void {
  resyncs.add(resync)
  schedule()
  return () => {
    resyncs.delete(resync)
    if (resyncs.size === 0) {
      clearTimeout(timer)
      timer = undefined
      stopWaitingForShow?.()
      stopWaitingForShow = undefined
    }
  }
}
