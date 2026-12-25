import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/runtime-environment-revision'
import type { LoopSnapshot } from '../../../shared/fork-loops/loop-types'
import { makePairedLoop } from './paired-loop-host.test-fixture'
import {
  PAIRED_LOOPS_INTERVAL_MS,
  refreshPairedLoops,
  watchPairedLoops
} from './paired-loops-poller'
import { pairedLoopsStore, readPairedLoops, recordPairedLoop } from './paired-loops-store'

type PendingRead = { resolve: (loops: LoopSnapshot[]) => void; reject: (error: Error) => void }

const pending = vi.hoisted((): PendingRead[] => [])

vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: () =>
    new Promise<LoopSnapshot[]>((resolve, reject) => pending.push({ resolve, reject }))
}))

const settle = (ms = 0): Promise<unknown> => vi.advanceTimersByTimeAsync(ms)

let releases: (() => void)[] = []

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const release of releases) {
    release()
  }
  releases = []
  pending.length = 0
  pairedLoopsStore.setState({ reads: new Map() })
  vi.useRealTimers()
})

it('shares one read between watchers and stops with the last one', async () => {
  const first = watchPairedLoops('env-a')
  const second = watchPairedLoops('env-a')
  expect(pending).toHaveLength(1)
  first()
  first()
  pending[0].resolve([makePairedLoop()])
  await settle(PAIRED_LOOPS_INTERVAL_MS)
  expect(pending).toHaveLength(2)

  second()
  await settle(PAIRED_LOOPS_INTERVAL_MS * 3)
  expect(pending).toHaveLength(2)
})

it('keeps the last list, unconfirmed, when a later read fails', async () => {
  releases.push(watchPairedLoops('env-a'))
  pending[0].resolve([makePairedLoop()])
  await settle(PAIRED_LOOPS_INTERVAL_MS)
  pending[1].reject(new Error('timed out'))
  await settle()

  expect(readPairedLoops('env-a')).toMatchObject({ confirmed: false, loops: [{ id: 'loop-1' }] })
})

it('ignores a read that started before the newest action result', async () => {
  releases.push(watchPairedLoops('env-a'))
  pending[0].resolve([makePairedLoop()])
  await settle(PAIRED_LOOPS_INTERVAL_MS)
  recordPairedLoop('env-a', makePairedLoop({ state: 'paused' }))
  refreshPairedLoops('env-a')
  pending[1].resolve([makePairedLoop({ state: 'running' })])
  await settle()

  expect(readPairedLoops('env-a')?.loops?.[0].state).toBe('paused')
})

it('drops the list of a host whose id now names another machine', async () => {
  const environments = [{ id: 'env-a', createdAt: 1 }]
  replaceRuntimeEnvironmentRevisions(environments)
  releases.push(watchPairedLoops('env-a'))
  pending[0].resolve([makePairedLoop()])
  await settle(PAIRED_LOOPS_INTERVAL_MS)
  replaceRuntimeEnvironmentRevisions(environments, { retired: ['env-a'], sameHost: [] })
  pending[1].resolve([makePairedLoop({ name: 'From the old machine' })])
  await settle()

  expect(readPairedLoops('env-a')).toBeUndefined()
  expect(pending).toHaveLength(3)
})
