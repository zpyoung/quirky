import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import type * as FilesystemAuth from '../ipc/filesystem-auth'
import type { FsChangeEvent } from '../../shared/filesystem-entry-types'
import { WatcherProcessFailure } from '../ipc/parcel-watcher-process-failure'
import { acquireWatcherRemovalGate } from '../ipc/watcher-removal-gate'

const {
  resolveAuthorizedPathMock,
  statMock,
  watchMock,
  watchInWatcherProcessMock,
  closeWatcherInWatcherProcessMock
} = vi.hoisted(() => ({
  resolveAuthorizedPathMock: vi.fn(),
  statMock: vi.fn(),
  watchMock: vi.fn(),
  watchInWatcherProcessMock: vi.fn(),
  closeWatcherInWatcherProcessMock: vi.fn()
}))

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof Fs>('fs')
  return {
    ...actual,
    watch: watchMock
  }
})

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof FsPromises>('fs/promises')
  return {
    ...actual,
    stat: statMock
  }
})

// The local (non-SSH) watch path delegates to the isolated watcher process.
vi.mock('./file-watcher-host', () => ({
  closeFileExplorerWatcherInWatcherProcess: closeWatcherInWatcherProcessMock,
  watchFileExplorerInWatcherProcess: watchInWatcherProcessMock
}))

vi.mock('../ipc/filesystem-auth', async () => {
  const actual = await vi.importActual<typeof FilesystemAuth>('../ipc/filesystem-auth')
  return {
    ...actual,
    resolveAuthorizedPath: resolveAuthorizedPathMock
  }
})

import {
  _getRuntimeFileWatcherReleaseCountForTests,
  _resetRuntimeFileWatcherLeasesForTests,
  awaitRuntimeFileWatcherUnsubscribes
} from './files/watch/file-watcher-leases'
import { RuntimeFileCommands } from './quirky-runtime-files'

function createRuntimeFileCommands(rootPath: string) {
  const store = { getRepo: vi.fn(() => undefined) }
  const commands = new RuntimeFileCommands({
    getRuntimeId: () => 'runtime-1',
    requireStore: () => store,
    resolveWorktreeSelector: vi.fn(async () => ({
      id: 'wt-1',
      repoId: 'repo-1',
      path: rootPath
    })),
    resolveRuntimeFileTarget: vi.fn(async () => ({
      worktree: {
        id: 'wt-1',
        repoId: 'repo-1',
        path: rootPath
      },
      executionHostId: 'local'
    })),
    resolveRuntimeGitTarget: vi.fn(),
    openFile: vi.fn()
  } as never)
  return { commands, store }
}

describe('RuntimeFileCommands file watching', () => {
  const originalPlatform = process.platform

  beforeEach(() => {
    vi.useFakeTimers()
    resolveAuthorizedPathMock.mockReset()
    statMock.mockReset()
    watchMock.mockReset()
    watchInWatcherProcessMock.mockReset()
    closeWatcherInWatcherProcessMock.mockReset()
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: originalPlatform
    })
  })

  afterEach(async () => {
    await awaitRuntimeFileWatcherUnsubscribes()
    _resetRuntimeFileWatcherLeasesForTests()
    Object.defineProperty(process, 'platform', {
      configurable: true,
      value: originalPlatform
    })
    vi.useRealTimers()
  })

  // Issues #5308/#8212: the local recursive watch runs out of process so the
  // blocking initial crawl and native faults cannot take down the serve runtime.
  it('delegates local recursive watching to the watcher process', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/home5/Brian')
    statMock.mockResolvedValue({ isDirectory: () => true })

    const captured: { cb?: (events: FsChangeEvent[]) => void } = {}
    const watcherDispose = vi.fn()
    watchInWatcherProcessMock.mockImplementation((_rootPath, cb) => {
      captured.cb = cb
      return Promise.resolve(watcherDispose)
    })

    const onEvents = vi.fn()
    const { commands } = createRuntimeFileCommands('/home5/Brian')
    const controller = new AbortController()
    const unsubscribe = await commands.watchFileExplorer(
      'id:wt-1',
      onEvents,
      vi.fn(),
      controller.signal
    )

    expect(watchInWatcherProcessMock).toHaveBeenCalledWith(
      '/home5/Brian',
      expect.any(Function),
      expect.any(Function),
      controller.signal
    )

    // Events surfaced by the watcher process reach the caller.
    captured.cb?.([{ kind: 'update', absolutePath: '/home5/Brian/a.txt', isDirectory: false }])
    expect(onEvents).toHaveBeenCalledWith([
      { kind: 'update', absolutePath: '/home5/Brian/a.txt', isDirectory: false }
    ])

    // Unsubscribe tears the subscription down (dispose runs on the shutdown-drain
    // microtask, so await the drain before asserting).
    unsubscribe()
    await awaitRuntimeFileWatcherUnsubscribes()
    expect(watcherDispose).toHaveBeenCalledTimes(1)
  })

  it('propagates a watcher process failure to the caller', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/repo')
    statMock.mockResolvedValue({ isDirectory: () => true })
    watchInWatcherProcessMock.mockRejectedValue(new Error('watcher_process_failed'))
    const { commands } = createRuntimeFileCommands('/repo')

    await expect(commands.watchFileExplorer('id:wt-1', vi.fn())).rejects.toThrow(
      'watcher_process_failed'
    )
  })

  it('retains pre-publication watcher setup ownership through destructive cleanup', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/repo')
    statMock.mockResolvedValue({ isDirectory: () => true })
    let resolvePhysicalExit: () => void = () => undefined
    const physicalExit = new Promise<void>((resolve) => {
      resolvePhysicalExit = resolve
    })
    const teardownError = new WatcherProcessFailure(
      'file watcher process did not exit after termination deadline',
      'supervisor',
      'process_unavailable',
      physicalExit
    )
    watchInWatcherProcessMock.mockRejectedValue(teardownError)
    closeWatcherInWatcherProcessMock.mockRejectedValueOnce(teardownError)
    const { commands } = createRuntimeFileCommands('/repo')

    await expect(commands.watchFileExplorer('id:wt-1', vi.fn())).rejects.toBe(teardownError)
    await expect(commands.closeFileExplorerWatchersForPath('/repo')).rejects.toBe(teardownError)
    expect(closeWatcherInWatcherProcessMock).toHaveBeenCalledWith('/repo')

    resolvePhysicalExit()
    await physicalExit
    await expect(commands.closeFileExplorerWatchersForPath('/repo')).resolves.toBeUndefined()
  })

  it('rejects a runtime watch throughout destructive removal', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/repo')
    statMock.mockResolvedValue({ isDirectory: () => true })
    const watcherDispose = vi.fn()
    watchInWatcherProcessMock.mockResolvedValue(watcherDispose)
    const { commands } = createRuntimeFileCommands('/repo')
    const removal = acquireWatcherRemovalGate('/repo')
    await removal.ready

    await expect(commands.watchFileExplorer('id:wt-1', vi.fn())).rejects.toMatchObject({
      code: 'watcher_removal_in_progress'
    })
    expect(watchInWatcherProcessMock).not.toHaveBeenCalled()

    removal.release()
    const unsubscribe = await commands.watchFileExplorer('id:wt-1', vi.fn())
    await unsubscribe()
    expect(watchInWatcherProcessMock).toHaveBeenCalledTimes(1)
  })

  it('awaits root-scoped runtime watcher teardown for deletion', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/repo')
    statMock.mockResolvedValue({ isDirectory: () => true })
    const teardownError = new Error('runtime watcher teardown failed')
    const watcherDispose = vi.fn().mockRejectedValueOnce(teardownError)
    watchInWatcherProcessMock.mockResolvedValue(watcherDispose)
    const { commands } = createRuntimeFileCommands('/repo')

    await commands.watchFileExplorer('id:wt-1', vi.fn())

    await expect(commands.closeFileExplorerWatchersForPath('/repo')).rejects.toBe(teardownError)
    await expect(commands.closeFileExplorerWatchersForPath('/repo')).resolves.toBeUndefined()
    expect(watcherDispose).toHaveBeenCalledTimes(2)
  })

  it('re-arms a logical runtime watch after removal aborts', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/repo')
    statMock.mockResolvedValue({ isDirectory: () => true })
    const firstDispose = vi.fn().mockResolvedValue(undefined)
    const replacementDispose = vi.fn().mockResolvedValue(undefined)
    watchInWatcherProcessMock
      .mockResolvedValueOnce(firstDispose)
      .mockResolvedValueOnce(replacementDispose)
    const onEvents = vi.fn()
    const onTerminalError = vi.fn()
    const { commands } = createRuntimeFileCommands('/repo')

    const unsubscribe = await commands.watchFileExplorer('id:wt-1', onEvents, onTerminalError)
    await commands.closeFileExplorerWatchersForPath('/repo')
    expect(firstDispose).toHaveBeenCalledTimes(1)

    await commands.restoreFileExplorerWatchersAfterFailedRemoval('/repo')

    expect(watchInWatcherProcessMock).toHaveBeenCalledTimes(2)
    expect(onTerminalError).not.toHaveBeenCalled()
    await unsubscribe()
    expect(replacementDispose).toHaveBeenCalledTimes(1)
  })

  it('re-arms a logical runtime watch after a timed-out child physically exits', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/repo')
    statMock.mockResolvedValue({ isDirectory: () => true })
    let resolvePhysicalExit: () => void = () => {}
    const physicalExit = new Promise<void>((resolve) => {
      resolvePhysicalExit = resolve
    })
    const teardownError = new WatcherProcessFailure(
      'file watcher process did not exit after termination deadline',
      'supervisor',
      'process_unavailable',
      physicalExit
    )
    const firstDispose = vi.fn().mockRejectedValue(teardownError)
    const replacementDispose = vi.fn().mockResolvedValue(undefined)
    watchInWatcherProcessMock
      .mockResolvedValueOnce(firstDispose)
      .mockResolvedValueOnce(replacementDispose)
    const { commands } = createRuntimeFileCommands('/repo')

    const unsubscribe = await commands.watchFileExplorer('id:wt-1', vi.fn())
    await expect(commands.closeFileExplorerWatchersForPath('/repo')).rejects.toBe(teardownError)
    await commands.restoreFileExplorerWatchersAfterFailedRemoval('/repo')
    expect(watchInWatcherProcessMock).toHaveBeenCalledTimes(1)

    resolvePhysicalExit()
    await physicalExit
    await vi.waitFor(() => expect(watchInWatcherProcessMock).toHaveBeenCalledTimes(2))

    await unsubscribe()
    expect(replacementDispose).toHaveBeenCalledTimes(1)
  })

  it('does not re-arm a stopped runtime watch after a timed-out child exits', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/repo')
    statMock.mockResolvedValue({ isDirectory: () => true })
    let resolvePhysicalExit: () => void = () => {}
    const physicalExit = new Promise<void>((resolve) => {
      resolvePhysicalExit = resolve
    })
    const teardownError = new WatcherProcessFailure(
      'file watcher process did not exit after termination deadline',
      'supervisor',
      'process_unavailable',
      physicalExit
    )
    const firstDispose = vi.fn().mockRejectedValue(teardownError)
    watchInWatcherProcessMock.mockResolvedValue(firstDispose)
    const { commands } = createRuntimeFileCommands('/repo')

    const unsubscribe = await commands.watchFileExplorer('id:wt-1', vi.fn())
    await expect(commands.closeFileExplorerWatchersForPath('/repo')).rejects.toBe(teardownError)
    await commands.restoreFileExplorerWatchersAfterFailedRemoval('/repo')
    await expect(unsubscribe()).rejects.toBe(teardownError)

    resolvePhysicalExit()
    await physicalExit
    await Promise.resolve()

    expect(watchInWatcherProcessMock).toHaveBeenCalledTimes(1)
    expect(_getRuntimeFileWatcherReleaseCountForTests()).toBe(0)
  })

  it('clears a failed runtime release after physical child exit', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/repo')
    statMock.mockResolvedValue({ isDirectory: () => true })
    let resolvePhysicalExit: () => void = () => {}
    const physicalExit = new Promise<void>((resolve) => {
      resolvePhysicalExit = resolve
    })
    const teardownError = new WatcherProcessFailure(
      'file watcher process did not exit after termination deadline',
      'supervisor',
      'process_unavailable',
      physicalExit
    )
    const watcherDispose = vi.fn().mockRejectedValue(teardownError)
    watchInWatcherProcessMock.mockResolvedValue(watcherDispose)
    const { commands } = createRuntimeFileCommands('/repo')

    await commands.watchFileExplorer('id:wt-1', vi.fn())

    await expect(commands.closeFileExplorerWatchersForPath('/repo')).rejects.toBe(teardownError)
    await expect(commands.closeFileExplorerWatchersForPath('/repo')).rejects.toBe(teardownError)
    expect(watcherDispose).toHaveBeenCalledTimes(1)

    resolvePhysicalExit()
    await physicalExit
    await Promise.resolve()

    await expect(commands.closeFileExplorerWatchersForPath('/repo')).resolves.toBeUndefined()
    expect(watcherDispose).toHaveBeenCalledTimes(1)
  })

  it('tracks watcher unsubscribe work so shutdown can await it', async () => {
    resolveAuthorizedPathMock.mockResolvedValue('/repo')
    statMock.mockResolvedValue({ isDirectory: () => true })

    let resolveDispose: () => void = () => {}
    const disposeMock = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveDispose = resolve
        })
    )
    watchInWatcherProcessMock.mockResolvedValue(disposeMock)
    const { commands } = createRuntimeFileCommands('/repo')

    const unsubscribe = await commands.watchFileExplorer('id:wt-1', vi.fn())
    unsubscribe()

    let drained = false
    const drainPromise = awaitRuntimeFileWatcherUnsubscribes().then(() => {
      drained = true
    })
    await Promise.resolve()

    expect(disposeMock).toHaveBeenCalledTimes(1)
    expect(drained).toBe(false)

    resolveDispose()
    await drainPromise
    expect(drained).toBe(true)
  })
})
