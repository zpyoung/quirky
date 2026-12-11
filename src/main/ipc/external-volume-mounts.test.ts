import { EventEmitter } from 'node:events'
import { setImmediate } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/constants'
import type { Repo } from '../../shared/repo-types'
import { composeWorktreeId } from '../../shared/worktree/id'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { onExternalVolumesMounted } from './external-volume-mounts'
import { waitForMountedWatcherRoot } from './filesystem-watcher-local-capacity'
import { watchWorkspaceVolumes } from './workspace-volume-recovery'

const { watch, opendir, lstat, stat } = vi.hoisted(() => ({
  watch: vi.fn(),
  opendir: vi.fn(),
  lstat: vi.fn(),
  stat: vi.fn()
}))
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  watch
}))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  opendir,
  lstat,
  stat
}))

function identity(dev = 1n, ino = 2n, birthtimeNs = 3n) {
  return { dev, ino, birthtimeNs, isDirectory: () => true }
}

function listing(names: readonly string[], afterEntries?: () => void) {
  return {
    async *[Symbol.asyncIterator]() {
      try {
        for (const name of names) {
          yield { name, isDirectory: () => true }
        }
      } finally {
        afterEntries?.()
      }
    }
  }
}

class SimulatedVolumeWatcher extends EventEmitter {
  readonly close = vi.fn()
}

describe.skipIf(process.platform !== 'darwin')('external volume observation', () => {
  const watchers: SimulatedVolumeWatcher[] = []
  const stops: (() => void)[] = []
  const arrivals: string[][] = []

  beforeEach(() => {
    vi.resetAllMocks()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    watch.mockImplementation((_path, _options, callback: () => void) => {
      const watcher = new SimulatedVolumeWatcher()
      watcher.on('change', callback)
      watchers.push(watcher)
      return watcher
    })
    opendir.mockResolvedValue(listing(['Data']))
    lstat.mockResolvedValue(identity())
  })

  afterEach(() => {
    for (const stop of stops.splice(0).reverse()) {
      stop()
    }
    watchers.length = 0
    arrivals.length = 0
    vi.restoreAllMocks()
  })

  function subscribe(): () => void {
    const stop = onExternalVolumesMounted((volumes) => arrivals.push([...volumes]))
    stops.push(stop)
    return stop
  }

  async function observe(): Promise<void> {
    watchers.at(-1)?.emit('change')
    await setImmediate()
  }

  it('reports a confirmed replacement under a stable mount name, but not a stable identity', async () => {
    subscribe()
    await setImmediate()
    await observe()
    expect(arrivals).toEqual([['/Volumes/Data']])

    for (const replacement of [identity(1n, 4n), identity(5n, 4n), identity(5n, 4n, 6n)]) {
      lstat.mockResolvedValue(replacement)
      await observe()
    }
    await observe()
    expect(arrivals).toEqual(Array.from({ length: 4 }, () => ['/Volumes/Data']))
  })

  it('retains an unresolved entry while reporting independently identified arrivals', async () => {
    subscribe()
    await setImmediate()

    opendir.mockResolvedValue(listing(['Data', 'New']))
    lstat.mockRejectedValueOnce(new Error('mount root unavailable'))
    await observe()
    await observe()
    expect(arrivals).toEqual([['/Volumes/Data'], ['/Volumes/New']])

    opendir.mockResolvedValue(listing(['New']))
    await observe()
    opendir.mockResolvedValue(listing(['Data', 'New']))
    await observe()
    expect(arrivals).toEqual([['/Volumes/Data'], ['/Volumes/New'], ['/Volumes/Data']])
  })

  it('does not commit an incomplete listing or lose the change queued during a failed read', async () => {
    subscribe()
    await setImmediate()

    opendir.mockRejectedValueOnce(new Error('listing unavailable'))
    await observe()
    opendir.mockResolvedValueOnce(
      listing(['NotObserved'], () => {
        throw new Error('listing interrupted')
      })
    )
    await observe()
    await observe()
    expect(arrivals).toEqual([['/Volumes/Data']])

    const failedOpen = Promise.withResolvers<ReturnType<typeof listing>>()
    opendir.mockReturnValueOnce(failedOpen.promise)
    watchers[0].emit('change')
    lstat.mockResolvedValue(identity(7n))
    watchers[0].emit('change')
    failedOpen.reject(new Error('listing unavailable'))
    await setImmediate()
    expect(arrivals).toEqual([['/Volumes/Data'], ['/Volumes/Data']])
  })

  it('does not replay a stable arrival when a failed watcher is recreated', async () => {
    subscribe()
    await setImmediate()
    watchers[0].emit('error', new Error('watcher backend failed'))
    const reopenedArrivals: string[][] = []
    stops.push(onExternalVolumesMounted((volumes) => reopenedArrivals.push([...volumes])))
    await setImmediate()
    expect(arrivals).toEqual([['/Volumes/Data']])
    expect(reopenedArrivals).toEqual([])

    lstat.mockResolvedValue(identity(7n))
    await observe()
    expect(arrivals).toEqual([['/Volumes/Data'], ['/Volumes/Data']])
    expect(reopenedArrivals).toEqual([['/Volumes/Data']])
  })

  it('closes a capped scan without treating it as an inventory', async () => {
    subscribe()
    await setImmediate()

    const closed = vi.fn()
    opendir.mockResolvedValueOnce(
      listing(
        Array.from({ length: 300 }, (_, index) => `Unqualified-${index}`),
        closed
      )
    )
    lstat.mockClear()
    await observe()
    expect(closed).toHaveBeenCalledOnce()
    expect(lstat).toHaveBeenCalledTimes(256)
    await observe()
    expect(arrivals).toEqual([['/Volumes/Data']])
  })

  it('retires a pending scan on last unsubscribe and ignores callbacks from the previous watcher', async () => {
    const pendingIdentity = Promise.withResolvers<ReturnType<typeof identity>>()
    lstat.mockReturnValueOnce(pendingIdentity.promise)
    opendir.mockResolvedValueOnce(listing(['Old', 'NeverProbed']))
    const stop = subscribe()
    await setImmediate()

    stop()
    subscribe()
    watchers[0].emit('change')
    pendingIdentity.resolve(identity())
    await setImmediate()
    expect(watchers[0].close).toHaveBeenCalledOnce()
    expect(lstat.mock.calls.map(([path]) => path)).toEqual(['/Volumes/Old', '/Volumes/Data'])
    expect(arrivals).toEqual([['/Volumes/Data']])
  })

  it('retries a deferred Files watch when a replacement arrives during an inaccessible-root probe', async () => {
    subscribe()
    await setImmediate()
    const pendingStat = Promise.withResolvers<ReturnType<typeof identity>>()
    stat.mockReturnValueOnce(pendingStat.promise).mockResolvedValue(identity())
    const retry = vi.fn(async () => {})
    const wait = waitForMountedWatcherRoot('/Volumes/Data/folder')
    if (!wait) {
      throw new Error('missing Darwin mount retry')
    }
    stops.push(wait(retry, () => {}))
    lstat.mockResolvedValue(identity(7n))
    await observe()
    expect(retry).not.toHaveBeenCalled()
    pendingStat.reject(new Error('old root unavailable'))
    await setImmediate()
    expect(retry).toHaveBeenCalledOnce()

    lstat.mockResolvedValue(identity(8n))
    await observe()
    expect(retry).toHaveBeenCalledOnce()
  })

  it('routes local project, folder and saved checkout refreshes without adopting SSH or paired paths', async () => {
    const makeRepo = (id: string, path: string, extra: Partial<Repo> = {}): Repo => ({
      id,
      path,
      displayName: id,
      badgeColor: '#000000',
      addedAt: 1,
      ...extra
    })
    const repos = [
      makeRepo('project', '/Volumes/Data/repo'),
      makeRepo('folder', '/Volumes/Data/folder', { kind: 'folder' }),
      makeRepo('configured-root', '/local/project', {
        worktreeBasePath: '/Volumes/Data/worktrees'
      }),
      makeRepo('saved-checkout', '/local/another'),
      makeRepo('unrelated', '/Volumes/Database/other'),
      makeRepo('remote-meta-only', '/local/separate'),
      makeRepo('ssh', '/Volumes/Data/repo', { connectionId: 'other-machine' }),
      makeRepo('paired', '/Volumes/Data/repo', { executionHostId: 'runtime:other-machine' })
    ]
    const meta: WorktreeMeta = {
      displayName: 'checkout',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0
    }
    const localMeta = { [composeWorktreeId('saved-checkout', '/Volumes/Data/detached')]: meta }
    const refreshes: (readonly string[])[] = []
    const stop = watchWorkspaceVolumes(
      {
        getRepos: () => repos,
        getSettings: () => getDefaultSettings('/local/home'),
        getAllWorktreeMeta: () => ({
          ...localMeta,
          [composeWorktreeId('remote-meta-only', '/Volumes/Data/remote')]: {
            ...meta,
            hostId: 'ssh:other-machine'
          }
        }),
        getAllWorktreeMetaForHost: (hostId) => (hostId === 'local' ? localMeta : {})
      },
      (repoIds) => refreshes.push(repoIds)
    )
    stops.push(stop)
    await setImmediate()
    await observe()
    lstat.mockResolvedValue(identity(7n))
    await observe()
    stop()
    lstat.mockResolvedValue(identity(8n))
    watchers[0].emit('change')
    await setImmediate()
    const affected = ['project', 'folder', 'configured-root', 'saved-checkout']
    expect(refreshes).toEqual([affected, affected])
  })
})
