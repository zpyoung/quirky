import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import { TraceEventStore } from './trace-event-store'
import { costEvent, requestContext, usageBody } from './trace-cost-test-fixture'
import { toolEvent } from './trace-observation-test-fixture'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quirky-trace-event-store-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

it('leaves no copy of purged events in the file after many revisions', () => {
  const path = join(root, 'events.sqlite')
  const store = TraceEventStore.open(path)
  // Fixed input: whether SQLite leaves a copy when it moves rows depends on the exact page layout.
  let seed = 19
  const pick = (count: number): number => {
    seed = (seed * 48271) % 2147483647
    return seed % count
  }
  store.transact(() => {
    for (let revision = 1; revision <= 1200; revision += 1) {
      const collection = pick(2) === 0 ? 'erased' : 'kept'
      const event = toolEvent(
        `${collection}-event-${pick(200)}`,
        { project: 'p', host: 'h', session: 's' },
        0,
        { revision, name: 'x'.repeat(1 + pick(128)) }
      )
      store.hold(collection, event, Buffer.alloc(16), revision)
    }
  })
  const kept = store.tally('kept')

  store.purge(['erased'])

  expect(readFileSync(path, 'latin1').split('erased')).toHaveLength(1)
  expect(store.after('kept', 0, { limit: 500, receivedSince: 0 })).toHaveLength(kept.events)
  store.close()
})

it('finds what is past a full history’s limit without reading the rest of it', () => {
  const store = TraceEventStore.open(join(root, 'events.sqlite'))
  const fill = (collection: string, from: number, count: number): void =>
    store.transact(() => {
      for (let index = from; index < from + count; index += 1) {
        const event = toolEvent(`${index}`, { project: 'p', host: 'h', session: 's' }, 0)
        store.hold(collection, event, Buffer.alloc(16), index)
      }
    })
  const past = () => store.pastLimits(['closed', 'open'], { receivedSince: 0, maxBytes: 0 })
  const quickest = (): number =>
    Math.min(
      ...Array.from({ length: 7 }, () => {
        const from = performance.now()
        past()
        return performance.now() - from
      })
    )
  fill('closed', 0, 300)
  fill('open', 300, 300)
  const small = quickest()
  fill('closed', 600, 6000)
  fill('open', 6600, 6000)

  // Reading all of it takes about twenty times as long.
  expect(quickest()).toBeLessThan(small * 5)
  expect(past().positions).toEqual(Array.from({ length: 256 }, (_, index) => index + 1))
  store.close()
})

it('counts no hole before the events that a build without the sequence ledger kept', () => {
  const path = join(root, 'events.sqlite')
  const hold = (store: TraceEventStore, sequences: number[], ledger: boolean): void =>
    store.transact(() => {
      for (const sequence of sequences) {
        const source = { id: 'source', epoch: 'epoch', sequence }
        const scope = { project: 'p', host: 'h', session: 's' }
        const event = toolEvent(`event-${sequence}`, scope, 0, { source })
        if (ledger) {
          store.sequences.see('c', event)
        }
        store.hold('c', event, Buffer.alloc(16), 0)
      }
      if (ledger) {
        store.sequences.noteStored()
      }
    })
  const reopened = (run: (store: TraceEventStore) => void): number => {
    const store = TraceEventStore.open(path)
    run(store)
    const missing = store.sequences.missing('c')
    store.close()
    return missing
  }

  reopened((store) => hold(store, [3, 4, 5], false))
  const older = new Database(path)
  older.exec('DROP TABLE sequence_run; DROP TABLE sequence_noted')
  older.close()
  expect(reopened((store) => hold(store, [6, 8], true))).toBe(1)
  expect(reopened((store) => hold(store, [12], true))).toBe(4)
  // The older build again, and then this one.
  reopened((store) => hold(store, [10], false))
  expect(reopened(() => {})).toBe(1)
  expect(reopened((store) => hold(store, [11, 13], true))).toBe(0)
})

it('gives a delivery that comes again the receipt the contract defines', () => {
  const path = join(root, 'events.sqlite')
  const scope = { project: 'p', host: 'h', session: 's' }
  const hold = (seenAt: number, fields: Record<string, unknown>): unknown => {
    const store = TraceEventStore.open(path)
    try {
      return store.hold('c', toolEvent('event', scope, seenAt, fields), Buffer.alloc(16), seenAt)
    } finally {
      store.close()
    }
  }

  expect(hold(0, { revision: 2 })).toEqual({ status: 'accepted', reason: null })
  expect(hold(1, { revision: 2 })).toEqual({ status: 'duplicate', reason: null })
  expect(hold(2, { revision: 1, name: 'other' })).toEqual({ status: 'superseded', reason: null })
  expect(hold(3, { revision: 2, name: 'other' })).toEqual({
    status: 'rejected',
    reason: 'revision_conflict'
  })
  expect(hold(4, { revision: 3, name: 'other' })).toEqual({ status: 'revised', reason: null })
})

it('keeps what stood in a request apart from the event, and lets go of both together', () => {
  const path = join(root, 'events.sqlite')
  const store = TraceEventStore.open(path)
  const request = (revision: number, system: string) =>
    costEvent(
      1,
      usageBody(1, [1, 1, 0, 0]),
      {},
      { revision, ...requestContext({ system: [system, 'undated'], said: ['one'] }) }
    )
  const [first, second] = [request(1, 'system-print-1'), request(2, 'system-print-2')]
  const held = () => store.after('c', 0, { limit: 5, receivedSince: 0 })
  store.hold('c', first, Buffer.alloc(16), 1)

  // An older build reads this table alone, and refuses an event with a field it doesn't know.
  expect(held()[0]?.event).not.toHaveProperty('context')
  expect(store.withContexts('c', held()).map(({ event }) => event)).toEqual([first])

  store.hold('c', second, Buffer.alloc(16), 2)
  expect(store.withContexts('c', held()).map(({ event }) => event)).toEqual([second])

  store.purge(['c'])
  store.close()
  expect(readFileSync(path, 'latin1')).not.toContain('system-print')
})

it.each<[string, (store: TraceEventStore) => void]>([
  ['a step of an erase', (store) => expect(store.eraseSome(['c'])).toBe(true)],
  [
    'the size limit',
    (store) => store.remove(store.pastLimits(['c'], { receivedSince: 0, maxBytes: 0 }).positions)
  ],
  [
    'the age limit',
    (store) => store.remove(store.pastLimits(['c'], { receivedSince: 9, maxBytes: 1e9 }).positions)
  ],
  ['a closed collection’s end', (store) => store.forget(['c'])]
])('leaves no fingerprint of an event that %s removed', (_way, remove) => {
  const path = join(root, 'events.sqlite')
  const store = TraceEventStore.open(path)
  const print = requestContext({ system: ['system-print', 'undated'], said: ['one'] })
  for (const collection of ['c', 'kept']) {
    const event = costEvent(1, usageBody(1, [1, 1, 0, 0]), {}, print)
    store.hold(collection, event, Buffer.alloc(16), 1)
  }

  remove(store)
  store.discardDeletedBytes()
  store.close()

  const file = new Database(path)
  expect(file.prepare('SELECT count(*) AS held FROM event_context').get()).toEqual({ held: 1 })
  file.close()
  expect(readFileSync(path, 'latin1').split('system-print')).toHaveLength(2)
})
