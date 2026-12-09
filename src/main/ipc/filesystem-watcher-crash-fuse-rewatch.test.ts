import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { handleMock, subscribeMock, isVisible, hasWindow } = vi.hoisted(() => ({
  handleMock: vi.fn(),
  subscribeMock: vi.fn(),
  isVisible: vi.fn(() => true),
  hasWindow: vi.fn(() => true)
}))

// pause notices have their own tests; keep them out of this file's send counts
vi.mock('./filesystem-watcher-pause-state', () => ({
  publishLocalWatchPause: () => new Set<number>(),
  sendLocalWatchPauseTo: () => {},
  noteLocalWatchErrored: () => {},
  resetLocalWatchPauseState: () => {}
}))
vi.mock('electron', async () => ({
  // The mock factory runs before static imports.
  app: new (await import('node:events')).EventEmitter(),
  ipcMain: { handle: handleMock },
  BrowserWindow: {
    getAllWindows: () => (hasWindow() ? [{ isDestroyed: () => false, isVisible }] : [])
  }
}))
vi.mock('node:fs/promises', () => ({ stat: vi.fn(async () => ({ isDirectory: () => true })) }))
vi.mock('./parcel-watcher-process', () => ({
  subscribeViaWatcherProcess: subscribeMock,
  disposeWatcherProcess: vi.fn()
}))

import { app } from 'electron'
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
const polled = { ...watchArgs, events: [], watchStillDown: true }
const explorerPoll = { ...polled, events: recovered.events }

describe('local watcher after the crash fuse opens', () => {
  let watchWorktree: WatchHandler
  let unwatchWorktree: WatchHandler

  beforeEach(async () => {
    vi.useRealTimers()
    handleMock.mockReset()
    subscribeMock.mockReset()
    isVisible.mockReturnValue(true)
    hasWindow.mockReturnValue(true)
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

  async function watchThenTripFuse(worktreePath = watchArgs.worktreePath, senderId = 1) {
    const callbacks: WatchCallback[] = []
    subscribeMock.mockImplementation(async (_dir: string, callback: WatchCallback) => {
      callbacks.push(callback)
      return { unsubscribe: vi.fn().mockResolvedValue(undefined) }
    })
    const sender = createWatcherSender(senderId)
    await watchWorktree({ sender }, { worktreePath })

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
    expect(sender.send.mock.calls).toEqual(
      Array.from({ length: 29 }, (_, index) => [
        'fs:changed',
        (index + 1) % 6 === 0 ? explorerPoll : polled
      ])
    )

    await vi.advanceTimersByTimeAsync(1)
    expect(subscribeMock).toHaveBeenCalledTimes(2)
    expect(sender.send).toHaveBeenLastCalledWith('fs:changed', recovered)
    sender.send.mockClear()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sender.send).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('spaces Explorer overflows per root when another paused root joins mid-cycle', async () => {
    vi.useFakeTimers()
    const first = await watchThenTripFuse()
    await vi.advanceTimersByTimeAsync(15_000)
    const second = await watchThenTripFuse('/repo-b', 2)

    await vi.advanceTimersByTimeAsync(45_000)
    expect(first.send).toHaveBeenLastCalledWith('fs:changed', explorerPoll)
    expect(second.send).toHaveBeenLastCalledWith('fs:changed', {
      ...polled,
      worktreePath: '/repo-b'
    })

    await vi.advanceTimersByTimeAsync(20_000)
    expect(first.send).toHaveBeenLastCalledWith('fs:changed', polled)
    expect(second.send).toHaveBeenLastCalledWith('fs:changed', {
      ...explorerPoll,
      worktreePath: '/repo-b',
      events: [{ kind: 'overflow', absolutePath: '/repo-b' }]
    })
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

  it.each(['hidden', 'absent'])(
    'parks with %s windows, resumes on show, and cancels on shutdown',
    async (state) => {
      vi.useFakeTimers()
      vi.stubEnv('QUIRKY_BACKGROUND_LAUNCH', '')
      vi.stubEnv('QUIRKY_QUIRKYD_SIDECAR', '')
      vi.stubEnv('QUIRKY_E2E_HEADLESS', '')
      isVisible.mockReturnValue(false)
      hasWindow.mockReturnValue(state !== 'absent')
      const sender = await watchThenTripFuse()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(sender.send).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(1) // Only the cooldown retry.

      notifyMainWindowBecameVisible()
      expect(sender.send).not.toHaveBeenCalled()
      hasWindow.mockReturnValue(true)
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
    }
  )

  it('parks without windows in a windowless launch and resumes on window attachment', async () => {
    vi.useFakeTimers()
    vi.stubEnv('QUIRKY_BACKGROUND_LAUNCH', '1')
    hasWindow.mockReturnValue(false)
    isVisible.mockReturnValue(false)
    const sender = await watchThenTripFuse()

    await vi.advanceTimersByTimeAsync(30_000)
    expect(sender.send).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
    hasWindow.mockReturnValue(true)
    app.emit('browser-window-created')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(sender.send.mock.calls).toEqual([['fs:changed', polled]])

    hasWindow.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(10_000)
    await closeAllWatchers()
    hasWindow.mockReturnValue(true)
    app.emit('browser-window-created')
    expect(vi.getTimerCount()).toBe(0)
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
