import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TRAJECTORY_CAPABILITIES } from '../../packages/plugin-sdk/trajectory'
import { TRACE_LIMITS } from '../../shared/trace-observation'
import { TraceObservationService, type TraceSessionCaller } from './trace-observation-service'
import { ALPHA, ALPHA_WORKSPACE, toolEvent, TRACE_CATALOG } from './trace-observation-test-fixture'
import {
  TraceStoreError,
  TraceStoreLostError,
  type TraceDelivery,
  type TraceRetention,
  type TraceStoreAdapter
} from './trace-store-adapter'

const HOUR_MS = 60 * 60_000
const GRANT = {
  project: ALPHA,
  agent: 'pi',
  workspaces: null,
  branches: null,
  holdouts: [],
  exportTo: ['fake.store'],
  limits: { maxAgeDays: 1, maxBytes: TRACE_LIMITS.maxBytes.minimum }
}
const CALLER: TraceSessionCaller = {
  record: {
    sessionId: 'session',
    provider: 'pi',
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: ALPHA_WORKSPACE,
      workspaceKind: 'git-worktree'
    }
  },
  holdsProof: true
}

let root: string
let now: number
let service: TraceObservationService
let deliveries: TraceDelivery[]
let retentions: TraceRetention[]
/** Decides each delivery in the store's place. */
let answer: (
  delivery: TraceDelivery,
  signal: AbortSignal
) => void | { refused: number } | Promise<void>
let purges: number
let reconnect: () => void

const store: TraceStoreAdapter = {
  id: GRANT.exportTo[0]!,
  holds: ['traces'],
  async deliver(delivery, signal) {
    deliveries.push(delivery)
    return answer(delivery, signal)
  },
  async purge() {
    purges += 1
  },
  onReady(listener) {
    reconnect = listener
  },
  async expire(retention) {
    retentions.push(retention)
  }
}

async function startService(): Promise<void> {
  service = new TraceObservationService({
    directory: join(root, 'trace-observation'),
    hostId: async () => 'host',
    consentHost: async () => 'host',
    catalog: async () => TRACE_CATALOG,
    now: () => now
  })
  service.connectStore(store)
  await service.start()
  await service.settled()
}

async function send(ids: string[], fields?: Record<string, unknown>): Promise<void> {
  const { collection, scope } = await service.openCollection(CALLER, TRAJECTORY_CAPABILITIES)
  await service.ingest(
    CALLER,
    collection,
    ids.map((id) => toolEvent(id, scope, now, fields))
  )
  await service.settled()
}

async function status() {
  const [scope] = (await service.status()).scopes
  return { ...scope!, copy: scope!.exports![0]! }
}

/** Passes the wait after a failure, as the sweep would find it. */
async function later(ms: number): Promise<void> {
  now += ms
  await send([])
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'quirky-trace-dispatch-'))
  now = Date.parse('2026-12-24T12:00:00.000Z')
  deliveries = []
  retentions = []
  purges = 0
  answer = () => {}
  await startService()
  await service.enable(GRANT)
})

afterEach(() => {
  service.stop()
  rmSync(root, { recursive: true, force: true })
})

it('leaves an overloaded store alone for as long as it asked', async () => {
  answer = () => {
    throw new TraceStoreError('busy', 5 * 60_000)
  }
  await send(['call-1'])
  expect((await status()).copy).toMatchObject({
    waiting: 1,
    delivered: 0,
    lastFailure: 'busy',
    retryAt: new Date(now + 5 * 60_000).toISOString()
  })

  answer = () => {}
  await later(4 * 60_000)
  expect(deliveries).toHaveLength(1)
  await later(60_000)
  expect((await status()).copy).toMatchObject({
    waiting: 0,
    delivered: 1,
    lastFailure: null,
    retryAt: null
  })
})

it('gives up on a batch that a store always fails on, counts it and sends the rest', async () => {
  answer = ({ events }) => {
    if (events.length === 64) {
      throw new Error('leakmarker')
    }
  }
  await send(Array.from({ length: 70 }, (_, index) => `call-${index}`))
  for (let attempt = 2; attempt <= 8; attempt += 1) {
    expect((await status()).copy).toMatchObject({ waiting: 70, lastFailure: 'failed' })
    await later(HOUR_MS)
  }

  expect(deliveries.map(({ events }) => events.length)).toEqual([...Array(8).fill(64), 6])
  expect((await status()).copy).toMatchObject({ waiting: 0, delivered: 6, unsent: 64 })
})

it.each([
  ['away', new TraceStoreError('offline')],
  ['busy', new TraceStoreError('busy', HOUR_MS)]
])('never gives up on a store that is only %s', async (_state, failure) => {
  answer = () => {
    throw failure
  }
  await send(['call-1'])
  for (let attempt = 0; attempt < 12; attempt += 1) {
    await later(HOUR_MS)
  }

  expect(deliveries).toHaveLength(13)
  expect((await status()).copy).toMatchObject({ waiting: 1, unsent: 0 })
})

it('ends the wait for a store that was away as soon as it is back', async () => {
  answer = () => {
    throw new TraceStoreError('offline')
  }
  await send(['call-1'])
  answer = () => {}
  reconnect()
  await service.settled()

  expect((await status()).copy).toMatchObject({ waiting: 0, delivered: 1, lastFailure: null })
})

it('asks a store that broke off a call as soon as it is back, but not each time it does', async () => {
  answer = () => {
    throw new TraceStoreLostError()
  }
  await send(['call-1'])
  for (let times = 0; times < 10; times += 1) {
    reconnect()
    await service.settled()
  }
  expect(deliveries).toHaveLength(2)
  expect((await status()).copy).toMatchObject({ waiting: 1, unsent: 0, lastFailure: 'failed' })

  answer = () => {}
  await later(HOUR_MS)
  answer = () => {
    throw new TraceStoreLostError()
  }
  await send(['call-2'])
  answer = () => {}
  reconnect()
  await service.settled()
  expect((await status()).copy).toMatchObject({ waiting: 0, delivered: 2, lastFailure: null })
})

it('neither asks again nor gives up when a store that fails or is busy only reconnects', async () => {
  for (const failure of [
    new TraceStoreError('busy', HOUR_MS),
    new TraceStoreError('failed'),
    new TraceStoreError('timeout')
  ]) {
    const asked = deliveries.length
    answer = () => {
      throw failure
    }
    await send([failure.failure])
    for (let times = 0; times < 10; times += 1) {
      reconnect()
      await service.settled()
    }
    expect(deliveries).toHaveLength(asked + 1)
    expect((await status()).copy).toMatchObject({ unsent: 0, lastFailure: failure.failure })

    answer = () => {}
    await later(HOUR_MS)
    expect((await status()).copy).toMatchObject({ waiting: 0, lastFailure: null })
  }
})

it('erases at once from a store that asked for time, and still sends it nothing', async () => {
  answer = () => {
    throw new TraceStoreError('busy', HOUR_MS)
  }
  await send(['call-1'])
  await service.erase(ALPHA, 'pi')
  answer = () => {}
  now += 1000
  await send(['call-2'])

  expect(purges).toBe(1)
  expect(deliveries).toHaveLength(1)
  const { copy, deletions } = await status()
  expect(deletions).toMatchObject([{ status: 'complete' }])
  expect(copy).toMatchObject({ waiting: 1, lastFailure: 'busy' })
  await later(HOUR_MS)
  expect((await status()).copy).toMatchObject({ waiting: 0, delivered: 1 })
})

it('cuts off a delivery to a store that a new grant leaves out', async () => {
  const cut = vi.fn()
  answer = (_delivery, signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        cut()
        reject(signal.reason)
      })
    })
  const sending = send(['call-1'])
  await vi.waitFor(() => expect(deliveries).toHaveLength(1))

  await service.enable({ ...GRANT, exportTo: [] })
  expect(cut).toHaveBeenCalledOnce()
  await sending
  expect(deliveries).toHaveLength(1)
})

it('counts what a store refused, and what left the history before it was sent', async () => {
  answer = () => ({ refused: 2 })
  await send(['call-1', 'call-2'])
  answer = () => {
    throw new TraceStoreError('offline')
  }
  await send(['call-3'])
  now += 24 * HOUR_MS + 1
  await service.stopCollecting(ALPHA, 'pi')
  service.stop()
  await startService()

  const { copy, lost, stored } = await status()
  expect(stored?.events).toBe(0)
  expect(lost).toMatchObject({ removed: 3 })
  expect(copy).toMatchObject({ waiting: 0, delivered: 2, refused: 2, unsent: 1 })
})

it('shows holes in what the agent sent, and none for a revision or a resend', async () => {
  const at = (sequence: number, revision = 1) => ({
    revision,
    source: { id: 'source', epoch: 'epoch', sequence }
  })
  await send(['call-2'], at(2))
  await send(['call-5'], at(5))
  expect((await status()).lost).toMatchObject({ missing: 3 })

  await send(['call-3'], at(3))
  await send(['call-3'], at(3))
  await send(['call-3'], at(4, 2))
  await send(['call-6'], at(6))
  expect((await status()).lost).toMatchObject({ missing: 1 })
})

it('gives a store the earlier events of a span that a new one belongs to', async () => {
  // The fixture's calls share one span.
  await send(['first'])
  await send(['second'])

  const [before, after] = deliveries
  expect(after!.events).toHaveLength(1)
  expect(after!.held.map(({ event }) => event.id)).toEqual(
    [before!, after!].map(({ events }) => events[0]!.id)
  )
  expect(after!.held[1]!.position).toBeGreaterThan(after!.held[0]!.position)
})

it('tells a store what it may still have, at most every five minutes', async () => {
  await send(['call-1'])
  await send(['call-2'])
  expect(retentions).toHaveLength(1)
  await later(5 * 60_000)

  const { collection, observer } = deliveries[0]!
  expect(retentions[1]).toEqual({
    observer,
    collections: [{ collection, receivedSince: now - 24 * HOUR_MS }]
  })
})
