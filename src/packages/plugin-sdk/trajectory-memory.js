import {
  createSequenceLedger,
  eventPosition,
  receipt,
  settleDelivery
} from './trajectory-delivery.js'
import {
  readTrajectoryEvent,
  TRAJECTORY_BATCH_LIMIT,
  TRAJECTORY_CAPABILITIES
} from './trajectory-event.js'

const copy = (value) => JSON.parse(JSON.stringify(value))

const newEpoch = () => Math.random().toString(36).slice(2)

/** Holds events in memory only, so a cursor from an earlier instance must be refused. */
export function createMemoryTrajectory({ maxEvents = 10_000, epoch = newEpoch() } = {}) {
  const held = new Map()
  const ledger = createSequenceLedger(maxEvents)
  const counts = { skipped: 0, rejected: 0, conflicts: 0, dropped: 0 }
  let head = 0

  function hold(key, event) {
    head += 1
    // Re-inserted, so a reader already past the older revision still meets the newer one.
    held.delete(key)
    held.set(key, { event: copy(event), position: head })
  }

  function acceptOne(value) {
    const read = readTrajectoryEvent(value)
    if (read.status === 'rejected') {
      counts.rejected += 1
      return receipt('rejected', null, read.reason)
    }
    if (read.status === 'skipped') {
      counts.skipped += 1
      if (read.position) {
        ledger.see(read.position)
      }
      return receipt('skipped', read.position?.id ?? null, read.reason)
    }
    const { event } = read
    const position = eventPosition(event)
    const key = JSON.stringify([position.project, position.host, event.id])
    const current = held.get(key)
    if (!current && held.size >= maxEvents) {
      counts.dropped += 1
      return receipt('dropped', event.id, 'capacity')
    }
    ledger.see(position)
    const settled = settleDelivery(current?.event ?? null, event)
    if (settled.status === 'accepted' || settled.status === 'revised') {
      hold(key, event)
    } else if (settled.reason === 'revision_conflict') {
      counts.conflicts += 1
    }
    return settled
  }

  function readPosition(cursor) {
    const at = cursor.lastIndexOf('.')
    const position = Number(cursor.slice(at + 1))
    return cursor.slice(0, at) === epoch && /^\d+$/.test(cursor.slice(at + 1)) && position <= head
      ? position
      : null
  }

  return {
    capabilities: copy(TRAJECTORY_CAPABILITIES),
    async accept(batch) {
      return batch.map((value, index) =>
        index < TRAJECTORY_BATCH_LIMIT ? acceptOne(value) : receipt('dropped', null, 'batch_limit')
      )
    },
    async coverage() {
      return {
        held: held.size,
        ...counts,
        untracked: ledger.untracked(),
        missing: ledger.missing()
      }
    },
    history: {
      async read({ project, host, run = null, cursor = null, limit = TRAJECTORY_BATCH_LIMIT }) {
        const from = cursor === null ? 0 : readPosition(cursor)
        if (from === null) {
          return { status: 'reset', reason: 'unknown_cursor' }
        }
        const size = Math.min(Math.max(Math.trunc(limit) || 1, 1), TRAJECTORY_BATCH_LIMIT)
        const events = []
        let last = head
        let more = false
        for (const { event, position } of held.values()) {
          const { scope } = event
          if (
            position <= from ||
            scope.project !== project ||
            scope.host !== host ||
            (run !== null && scope.run !== run)
          ) {
            continue
          }
          if (events.length === size) {
            more = true
            break
          }
          events.push(copy(event))
          last = position
        }
        return { status: 'page', events, cursor: `${epoch}.${more ? last : head}`, more }
      }
    },
    async purge({ project, host, run }) {
      let purged = 0
      for (const [key, { event }] of held) {
        const { scope } = event
        if (
          scope.project === project &&
          scope.host === host &&
          (run === null || scope.run === run)
        ) {
          held.delete(key)
          purged += 1
        }
      }
      return { purged }
    }
  }
}
