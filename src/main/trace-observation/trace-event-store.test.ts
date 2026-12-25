import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import Database from '../sqlite/sync-database'
import { TraceEventStore } from './trace-event-store'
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
