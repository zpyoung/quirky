import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { handleMock, subscribeMock, isVisible } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  subscribeMock: vi.fn(),
  isVisible: vi.fn(() => true)
}))

// pause notices have their own tests; keep them out of this file's send counts
vi.mock('./filesystem-watcher-pause-state', () => ({
  publishLocalWatchPause: () => new Set<number>(),
  sendLocalWatchPauseTo: () => {},
  noteLocalWatchErrored: () => {},
  resetLocalWatchPauseState: () => {}
}))
vi.mock('electron', () => ({
  ipcMain: { handle: handleMock },
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, isVisible }] }
}))
vi.mock('node:fs/promises', () => ({ stat: vi.fn(async () => ({ isDirectory: () => true })) }))
vi.mock('./parcel-watcher-process', () => ({
  subscribeViaWatcherProcess: subscribeMock,
  disposeWatcherProcess: vi.fn()
}))

import { closeAllWatchers } from './filesystem-watcher-shutdown'
import { registerFilesystemWatcherHandlers } from './filesystem-watcher-handlers'
import { WatcherProcessFailure } from './parcel-watcher-process-failure'
import { createWatcherSender, fireWatcherSenderEvent } from './filesystem-watcher-test-sender'
import { notifyMainWindowBecameVisible } from '../window/main-window-visibility'

type WatchCallback = (err: Error | null, events: unknown[]) => void

type WatchHandler = (event: unknown, args: unknown) => unknown

const watchArgs = { worktreePath: '/repo' }
const recovered = {
  ...watchArgs,
  events: [{ kind: 'overflow', absolutePath: watchArgs.worktreePath }],
  resync: true
}
const polled = { ...recovered, watchStillDown: true }

describe('local watcher after the crash fuse opens', () => {
  let watchWorktree: WatchHandler
  let unwatchWorktree: WatchHandler

  beforeEach(async () => {
    vi.useRealTimers()
    handleMock.mockReset()
    subscribeMock.mockReset()
    isVisible.mockReturnValue(true)
    handleMock.mockImplementation((channel: string, handler: WatchHandler) => {
      if (channel === 'fs:watchWorktree') {
        watchWorktree = handler
      } else if (channel === 'fs:unwatchWorktree') {
        unwatchWorktree = handler
      }
    })
    registerFilesystemWatcherHandlers()
    await closeAllWatchers()
  })

  afterEach(async () => {
    await closeAllWatchers()
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  async function watchThenTripFuse() {
    const callbacks: WatchCallback[] = []
    subscribeMock.mockImplementation(async (_dir: string, callback: WatchCallback) => {
      callbacks.push(callback)
      return { unsubscribe: vi.fn().mockResolvedValue(undefined) }
    })
    const sender = createWatcherSender(1)
    await watchWorktree({ sender }, watchArgs)

    callbacks[0](
      new WatcherProcessFailure('crashed repeatedly', 'supervisor', 'supervisor_crash_fuse'),
      []
    )
    sender.send.mockClear()
    return sender
  }

  it('polls without subscribing again until cooldown, then resyncs once the watch returns', async () => {
    vi.useFakeTimers()
    const sender = await watchThenTripFuse()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(sender.send.mock.calls).toEqual([['fs:changed', polled]])
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 10_001)
    expect(subscribeMock).toHaveBeenCalledTimes(1)
    expect(sender.send).toHaveBeenCalledTimes(29)

    await vi.advanceTimersByTimeAsync(1)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(sender.send).toHaveBeenLastCalledWith('fs:changed', recovered)
    sender.send.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sender.send).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['unwatch', 'destroyed'] as const)('stops polling and retrying on %s', async (detach) => {
    vi.useFakeTimers()
    const sender = await watchThenTripFuse()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sender.send).toHaveBeenCalledTimes(1)

    if (detach === 'unwatch') {
      unwatchWorktree({ sender }, watchArgs)
    } else {
      fireWatcherSenderEvent(sender, 'destroyed')
    }
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(sender.send).toHaveBeenCalledTimes(1)
    expect(subscribeMock).toHaveBeenCalledTimes(1)
  })

  it('parks polling while hidden, resumes on show, and cancels a parked poll on shutdown', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QUIRKY_BACKGROUND_LAUNCH', '')
    vi.stubEnv('QUIRKY_QUIRKYD_SIDECAR', '')
    vi.stubEnv('QUIRKY_E2E_HEADLESS', '')
    isVisible.mockReturnValue(false)
    const sender = await watchThenTripFuse()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sender.send).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1) // Only the cooldown retry.

    isVisible.mockReturnValue(true)
    notifyMainWindowBecameVisible()
    expect(sender.send.mock.calls).toEqual([['fs:changed', polled]])
    isVisible.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(vi.getTimerCount()).toBe(1)

    await closeAllWatchers()
    isVisible.mockReturnValue(true)
    notifyMainWindowBecameVisible()
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(sender.send).toHaveBeenCalledTimes(1)
    expect(subscribeMock).toHaveBeenCalledTimes(1)
  })

  it('keeps waiting while the fuse stays open and resyncs once it closes', async () => {
    vi.useFakeTimers()
    const fuseOpen = new WatcherProcessFailure(
      'watcher unavailable',
      'supervisor',
      'process_unavailable'
    )
    subscribeMock
      .mockRejectedValueOnce(fuseOpen)
      .mockRejectedValueOnce(fuseOpen)
      .mockResolvedValue({ unsubscribe: vi.fn().mockResolvedValue(undefined) })
    const sender = createWatcherSender(1)
    await watchWorktree({ sender }, watchArgs)
    expect(subscribeMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1)
    expect(subscribeMock).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(sender.send).toHaveBeenCalledTimes(29)
    expect(sender.send).toHaveBeenLastCalledWith('fs:changed', polled)

    await vi.advanceTimersByTimeAsync(10_000)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(sender.send).toHaveBeenCalledTimes(30)
    expect(sender.send).toHaveBeenLastCalledWith('fs:changed', polled)

    await vi.advanceTimersByTimeAsync(5 * 60_000 - 10_000)
    expect(subscribeMock).toHaveBeenCalledTimes(3)
    expect(sender.send).toHaveBeenLastCalledWith('fs:changed', recovered)
  })
})
