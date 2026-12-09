import { app, BrowserWindow } from 'electron'
import { isWindowlessLaunch } from '../window/foreground-activation-policy'
import { isMainWindowVisible, onMainWindowBecameVisible } from '../window/main-window-visibility'

const RESYNC_INTERVAL_MS = 10_000

// One timer across paused roots; each tick asks renderers to check only their open files.
const resyncs = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | undefined
let stopWaitingForWindow: (() => void) | undefined

function tick(): void {
  const windowless = isWindowlessLaunch()
  const windows = BrowserWindow.getAllWindows()
  if (!windows.some(windowless ? (window) => !window.isDestroyed() : isMainWindowVisible)) {
    const resume = (): void => {
      stopWaitingForWindow?.()
      stopWaitingForWindow = undefined
      if (windowless) {
        schedule()
      } else {
        tick()
      }
    }
    if (windowless) {
      // A headless renderer can attach without ever emitting show.
      app.on('browser-window-created', resume)
      stopWaitingForWindow = () => app.off('browser-window-created', resume)
    } else {
      stopWaitingForWindow = onMainWindowBecameVisible(resume)
    }
    return
  }
  for (const resync of resyncs) {
    resync()
  }
  schedule()
}

function schedule(): void {
  if (resyncs.size === 0 || timer || stopWaitingForWindow) {
    return
  }
  timer = setTimeout(() => {
    timer = undefined
    tick()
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
      stopWaitingForWindow?.()
      stopWaitingForWindow = undefined
    }
  }
}
