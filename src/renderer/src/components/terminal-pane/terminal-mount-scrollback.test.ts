import { afterEach, expect, it, vi } from 'vitest'
import type { TerminalLayoutSnapshot } from '../../../../shared/terminal-tab-types'
import {
  hydrateTerminalMountScrollback,
  removeRetainedTerminalScrollback,
  resolveTerminalMountScrollback,
  type TerminalMountScrollbackSource
} from './terminal-mount-scrollback'

const FIRST = '11111111-1111-4111-8111-111111111111'
const SECOND = '22222222-2222-4222-8222-222222222222'
const EMPTY: TerminalLayoutSnapshot = { root: null, activeLeafId: null, expandedLeafId: null }
const SPLIT: TerminalLayoutSnapshot = {
  ...EMPTY,
  root: {
    type: 'split',
    direction: 'horizontal',
    first: { type: 'leaf', leafId: FIRST },
    second: { type: 'leaf', leafId: SECOND }
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('mounts the current split with its current refs and newer parked bytes', async () => {
  const oldRead = Promise.withResolvers<string>()
  const read = vi.fn(({ ref }: { ref: string }) =>
    ref === 'old' ? oldRead.promise : Promise.resolve('current second')
  )
  vi.stubGlobal('window', { api: { session: { readTerminalScrollback: read } } })
  let source: TerminalMountScrollbackSource = {
    layout: { ...SPLIT, scrollbackRefsByLeafId: { [FIRST]: 'old', [SECOND]: 'old-second' } },
    localOnly: undefined
  }
  const replay = vi.fn()
  const pending = hydrateTerminalMountScrollback(
    'tab',
    () => source,
    (current, snapshots) => {
      replay(
        resolveTerminalMountScrollback(current, EMPTY, snapshots).buffersByLeafId,
        current.localOnly
      )
    }
  )
  await Promise.resolve()
  expect(replay).not.toHaveBeenCalled()
  source = {
    layout: { ...SPLIT, scrollbackRefsByLeafId: { [FIRST]: 'parked-disk', [SECOND]: 'new' } },
    localOnly: { [FIRST]: 'parked first' }
  }
  oldRead.resolve('retired first')
  await pending
  expect(replay).toHaveBeenCalledExactlyOnceWith(
    { [SECOND]: 'current second' },
    { [FIRST]: 'parked first' }
  )
  expect(read.mock.calls.map(([args]) => args.ref)).toEqual(['old', 'new'])
})

it('a retired mount cannot consume a shared read or start another read', async () => {
  const snapshotRead = Promise.withResolvers<string>()
  const read = vi.fn(() => snapshotRead.promise)
  vi.stubGlobal('window', { api: { session: { readTerminalScrollback: read } } })
  const sharedLayout = { ...SPLIT, scrollbackRefsByLeafId: { [FIRST]: 'same' } }
  let retired: TerminalMountScrollbackSource | null = {
    layout: { ...SPLIT, scrollbackRefsByLeafId: { [FIRST]: 'same', [SECOND]: 'retired-second' } },
    localOnly: undefined
  }
  const retiredMount = vi.fn()
  const oldPending = hydrateTerminalMountScrollback('tab', () => retired, retiredMount)
  const currentMount = vi.fn()
  const currentPending = hydrateTerminalMountScrollback(
    'tab',
    () => ({ layout: sharedLayout, localOnly: undefined }),
    (source, snapshots) =>
      currentMount(resolveTerminalMountScrollback(source, EMPTY, snapshots).buffersByLeafId)
  )
  await Promise.resolve()
  retired = null
  snapshotRead.resolve('shared scrollback')
  await Promise.all([oldPending, currentPending])
  expect(retiredMount).not.toHaveBeenCalled()
  expect(currentMount).toHaveBeenCalledExactlyOnceWith({ [FIRST]: 'shared scrollback' })
  expect(read).toHaveBeenCalledTimes(1)
})

it('a rejected read leaves its ref intact and does not suppress sibling history', async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error('IPC disconnected'))
    .mockResolvedValueOnce('saved first')
  vi.stubGlobal('window', { api: { session: { readTerminalScrollback: read } } })
  const source = {
    layout: { ...SPLIT, scrollbackRefsByLeafId: { [FIRST]: 'disk' } },
    localOnly: undefined
  }
  const retained = {
    ...SPLIT,
    buffersByLeafId: { [FIRST]: 'superseded first', [SECOND]: 'retained second' }
  }
  const replay = vi.fn()
  await hydrateTerminalMountScrollback(
    'tab',
    () => source,
    (current, snapshots) => {
      const layout = resolveTerminalMountScrollback(current, retained, snapshots)
      replay(layout.buffersByLeafId)
      expect(layout.scrollbackRefsByLeafId).toEqual({ [FIRST]: 'disk' })
      expect(snapshots?.get('disk')).toEqual({ kind: 'read-failed' })
    }
  )
  await hydrateTerminalMountScrollback(
    'tab',
    () => source,
    (current, snapshots) => {
      const cleared = removeRetainedTerminalScrollback(retained, SECOND)
      replay(resolveTerminalMountScrollback(current, cleared, snapshots).buffersByLeafId)
    }
  )
  expect(replay.mock.calls).toEqual([
    [{ [SECOND]: 'retained second' }],
    [{ [FIRST]: 'saved first' }]
  ])
})
