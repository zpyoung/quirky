import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startTerminalServicesAfterFirstWindowLoad } from './first-window-terminal-startup'

describe('first window before terminal services', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each(['onLoaded', 'onError'] as const)(
    'starts terminal services only after the first window settles via %s',
    async (settle) => {
      const startServices = vi.fn(() => ({}))
      let observer: Parameters<
        Parameters<typeof startTerminalServicesAfterFirstWindowLoad>[0]['openWindow']
      >[0] = {}
      startTerminalServicesAfterFirstWindowLoad({
        bindServices: vi.fn(),
        openWindow: (loadObserver) => {
          observer = loadObserver
        },
        shellPathReady: Promise.resolve(),
        startServices,
        fallbackServices: () => ({})
      })

      await vi.advanceTimersByTimeAsync(1_000)
      expect(startServices).not.toHaveBeenCalled()

      observer[settle]?.(new Error('load failed'))
      await vi.advanceTimersByTimeAsync(0)
      expect(startServices).toHaveBeenCalledOnce()
    }
  )

  it('starts terminal services when the first window never loads', async () => {
    const startServices = vi.fn(() => ({}))
    startTerminalServicesAfterFirstWindowLoad({
      bindServices: vi.fn(),
      openWindow: () => {},
      shellPathReady: Promise.resolve(),
      startServices,
      fallbackServices: () => ({})
    })

    await vi.advanceTimersByTimeAsync(4_000)
    expect(startServices).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(startServices).toHaveBeenCalledOnce()
  })

  it('falls back to local-PTY services when the startup chain rejects', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fallback = { local: true }
    const { services } = startTerminalServicesAfterFirstWindowLoad({
      bindServices: vi.fn(),
      openWindow: () => {},
      shellPathReady: Promise.reject(new Error('shell PATH probe failed')),
      startServices: vi.fn(() => ({ local: false })),
      fallbackServices: () => fallback
    })

    await vi.advanceTimersByTimeAsync(5_000)
    await expect(services).resolves.toBe(fallback)
    expect(consoleError).toHaveBeenCalledOnce()
  })
})
