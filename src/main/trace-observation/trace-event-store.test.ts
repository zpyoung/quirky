import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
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
