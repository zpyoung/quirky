import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  readTrajectoryEvent,
  TRAJECTORY_BATCH_LIMIT,
  TRAJECTORY_CAPABILITIES,
  type TrajectoryEvent,
  type TrajectoryPurgeScope,
  type TrajectoryReceipt,
  type TrajectoryStore
} from '../../packages/plugin-sdk/trajectory'
import {
  createSequenceLedger,
  eventPosition,
  receipt,
  settleDelivery
} from '../../packages/plugin-sdk/trajectory-delivery'
import { runKeyedSerializedOperation } from '../cli/keyed-promise-queue'
import { TrajectoryStoreError, type TrajectdbClient } from './trajectdb-client'
import {
  countQuery,
  deleteRowsStatement,
  heldQuery,
  ingestPayload,
  pageQuery,
  purgeStatement,
  readRow,
  rowIds,
  SEQUENCES_QUERY,
  TOTALS_QUERY,
  type PositionedEvent
} from './trajectory-event-rows'
import { numberIn } from './otlp-span-values'

/** Measured: 1.13.2 passes 1 GB of memory at about 50,000 events. */
export const TRAJECTDB_MAX_EVENTS = 20_000
const REQUEST_TIMEOUT_MS = 5_000
// Purges and coverage after a restart scan every row.
const PURGE_TIMEOUT_MS = 15_000

const keyOf = ({ id, scope }: TrajectoryEvent) => JSON.stringify([scope.project, scope.host, id])
const wholeProject = ({ scope }: TrajectoryEvent): TrajectoryPurgeScope => ({
  project: scope.project,
  host: scope.host,
  run: null
})

const StoredPosition = z.object({
  id: z.string(),
  project: z.string(),
  host: z.string(),
  source: z.string(),
  epoch: z.string(),
  sequence: z.number().int()
})

/**
 * Keeps the trajectory contract on a TrajectDB instance this process alone writes to. A rejected
 * `accept` acknowledged nothing, so sending the batch again is safe.
 */
export async function openTrajectdbStore(
  client: TrajectdbClient,
  { maxEvents = TRAJECTDB_MAX_EVENTS }: { maxEvents?: number } = {}
): Promise<TrajectoryStore> {
  const epoch = randomUUID()
  const ledger = createSequenceLedger(maxEvents)
  const counts = { skipped: 0, rejected: 0, conflicts: 0, dropped: 0 }
  const writes = new Map<string, Promise<void>>()
  let head = 0
  // Null after a write that may have been kept without an answer.
  let held: number | null = null
  let sequencesRestored = false

  async function countHeld(): Promise<number> {
    if (held === null) {
      const [totals] = await client.query(TOTALS_QUERY, REQUEST_TIMEOUT_MS)
      head = Math.max(head, numberIn(totals, 'position'))
      held = numberIn(totals, 'n')
    }
    return held
  }
  await countHeld()

  const write = <T>(operation: () => Promise<T>) =>
    runKeyedSerializedOperation(writes, 'write', operation)

  /** Rises across restarts and purges, so a reader never misses a later event. */
  function nextPosition(): number {
    head = Math.max(head + 1, Date.now() * 1000)
    return head
  }

  /** The newest held revision of each event, and older rows an interrupted write left behind. */
  async function findHeld(events: readonly TrajectoryEvent[]) {
    const found = new Map<string, TrajectoryEvent>()
    const outdated: TrajectoryEvent[] = []
    const scopes = Map.groupBy(events, (event) => JSON.stringify(wholeProject(event)))
    for (const group of scopes.values()) {
      const spanIds = [...new Set(group.map((event) => rowIds(event).spanId))]
      const rows = await client.query(
        heldQuery(wholeProject(group[0]), spanIds),
        REQUEST_TIMEOUT_MS
      )
      const reads = rows
        .map(readRow)
        .flatMap((read) => (read.status === 'read' ? [read.event] : []))
      for (const event of reads.sort((a, b) => b.revision - a.revision)) {
        if (found.has(keyOf(event))) {
          outdated.push(event)
        } else {
          found.set(keyOf(event), event)
        }
      }
    }
    return { found, outdated }
  }

  async function accept(batch: readonly unknown[]): Promise<TrajectoryReceipt[]> {
    const reads = batch.slice(0, TRAJECTORY_BATCH_LIMIT).map(readTrajectoryEvent)
    const events = reads.flatMap((read) => (read.status === 'read' ? [read.event] : []))
    let size = await countHeld()
    const { found, outdated } = await findHeld(events)
    const current = new Map(found)
    const added = { skipped: 0, rejected: 0, conflicts: 0, dropped: 0 }
    const rows = new Map<string, PositionedEvent>()
    const settled = reads.map((read) => {
      if (read.status === 'rejected') {
        added.rejected += 1
        return receipt('rejected', null, read.reason)
      }
      if (read.status === 'skipped') {
        added.skipped += 1
        return receipt('skipped', read.position?.id ?? null, read.reason)
      }
      const { event } = read
      const key = keyOf(event)
      const before = current.get(key) ?? null
      if (!before && size >= maxEvents) {
        added.dropped += 1
        return receipt('dropped', event.id, 'capacity')
      }
      const result = settleDelivery(before, event)
      if (result.status === 'accepted' || result.status === 'revised') {
        size += before ? 0 : 1
        current.set(key, event)
        // Deleted first, so its position follows the last revision like the in-memory adapter's.
        rows.delete(key)
        rows.set(key, { event, position: nextPosition() })
      } else if (result.reason === 'revision_conflict') {
        added.conflicts += 1
      }
      return result
    })
    held = null
    if (rows.size > 0) {
      const payload = ingestPayload([...rows.values()])
      const { accepted } = await client.ingest(payload, REQUEST_TIMEOUT_MS)
      if (accepted !== rows.size) {
        throw new TrajectoryStoreError('request_failed', 'TrajectDB kept only part of a batch.')
      }
    }
    // After the write, so losing the server in between never loses the event.
    const replaced = [...outdated, ...[...rows.keys()].flatMap((key) => found.get(key) ?? [])]
    const leftover = replaced.filter((event) => {
      const row = rows.get(keyOf(event))
      return !row || rowIds(row.event).traceId !== rowIds(event).traceId
    })
    if (leftover.length > 0) {
      await client.query(deleteRowsStatement(leftover), PURGE_TIMEOUT_MS)
    }
    held = size
    for (const name of ['skipped', 'rejected', 'conflicts', 'dropped'] as const) {
      counts[name] += added[name]
    }
    reads.forEach((read, index) => {
      if (read.status === 'read' && settled[index].reason !== 'capacity') {
        ledger.see(eventPosition(read.event))
      } else if (read.status === 'skipped' && read.position) {
        ledger.see(read.position)
      }
    })
    return batch.map((_, index) => settled[index] ?? receipt('dropped', null, 'batch_limit'))
  }

  async function restoreSequences(): Promise<void> {
    if (sequencesRestored) {
      return
    }
    for (const row of await client.query(SEQUENCES_QUERY, PURGE_TIMEOUT_MS)) {
      const position = StoredPosition.safeParse(row)
      if (position.success) {
        ledger.see(position.data)
      }
    }
    sequencesRestored = true
  }

  function readPosition(cursor: string): number | null {
    const at = cursor.lastIndexOf('.')
    const position = Number(cursor.slice(at + 1))
    return cursor.slice(0, at) === epoch && Number.isSafeInteger(position) && position <= head
      ? position
      : null
  }

  return {
    capabilities: structuredClone(TRAJECTORY_CAPABILITIES),
    accept: (batch) => write(() => accept(batch)),
    coverage: () =>
      write(async () => {
        await restoreSequences()
        return {
          held: await countHeld(),
          ...counts,
          untracked: ledger.untracked(),
          missing: ledger.missing()
        }
      }),
    history: {
      async read({ project, host, run = null, cursor = null, limit = TRAJECTORY_BATCH_LIMIT }) {
        const from = cursor === null ? 0 : readPosition(cursor)
        if (from === null) {
          return { status: 'reset', reason: 'unknown_cursor' }
        }
        const size = Math.min(Math.max(Math.trunc(limit) || 1, 1), TRAJECTORY_BATCH_LIMIT)
        const sql = pageQuery({ project, host, run }, from, size + 1)
        const rows = await client.query(sql, REQUEST_TIMEOUT_MS)
        const page = rows.slice(0, size)
        const events = page.flatMap((row) => {
          const read = readRow(row)
          return read.status === 'read' ? [read.event] : []
        })
        const last = Math.max(from, ...page.map((row) => numberIn(row, 'position')))
        return { status: 'page', events, cursor: `${epoch}.${last}`, more: rows.length > size }
      }
    },
    purge: (scope) =>
      write(async () => {
        const before = await countHeld()
        held = null
        const [result] = await client.query(purgeStatement(scope), PURGE_TIMEOUT_MS)
        const [left] = await client.query(countQuery(scope), REQUEST_TIMEOUT_MS)
        if (numberIn(left, 'n') !== 0) {
          throw new TrajectoryStoreError('request_failed', 'The purged scope is not empty.')
        }
        const purged = numberIn(result, 'affected')
        held = Math.max(0, before - purged)
        return { purged }
      })
  }
}
