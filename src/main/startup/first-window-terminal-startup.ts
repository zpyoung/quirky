import type { MainWindowLoadObserver } from '../window/main-window-contracts'

// a cold first launch after an update loaded 1.7s after the window was created on an 8-core laptop
const FIRST_WINDOW_LOAD_FALLBACK_MS = 5_000

type FirstWindowTerminalStartupOptions<TServices, TWindow> = {
  bindServices: (services: Promise<TServices>) => void
  openWindow: (loadObserver: MainWindowLoadObserver) => TWindow
  shellPathReady: Promise<void>
  startServices: () => TServices
  /** Services that leave terminals on local PTYs, for when the startup chain itself rejects. */
  fallbackServices: () => TServices
}

/**
 * Opens the first window before the terminal daemon and its startup services start.
 *
 * Staging and launching the daemon can block main before the window appears. Terminal
 * consumers wait on the bound services promise, so nothing observes the later start.
 */
export function startTerminalServicesAfterFirstWindowLoad<TServices, TWindow>(
  options: FirstWindowTerminalStartupOptions<TServices, TWindow>
): { window: TWindow; services: Promise<TServices> } {
  const firstWindowLoad = Promise.withResolvers<void>()
  const fallback = setTimeout(firstWindowLoad.resolve, FIRST_WINDOW_LOAD_FALLBACK_MS)
  fallback.unref()
  const services = Promise.all([options.shellPathReady, firstWindowLoad.promise])
    .then(options.startServices)
    .catch((error: unknown) => {
      console.error('[startup] terminal services failed to start; terminals use local PTYs', error)
      return options.fallbackServices()
    })
  options.bindServices(services)
  // a failed load has nothing left to protect, so terminals should not wait out the fallback
  const onLoadSettled = (): void => {
    clearTimeout(fallback)
    setImmediate(firstWindowLoad.resolve)
  }
  const window = options.openWindow({ onLoaded: onLoadSettled, onError: onLoadSettled })
  return { window, services }
}
