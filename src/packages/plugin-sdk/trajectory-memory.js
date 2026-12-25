import { canonicalJson } from './trajectory-canonical-json.js'
import {
  readTrajectoryEvent,
  TRAJECTORY_BATCH_LIMIT,
  TRAJECTORY_CAPABILITIES
} from './trajectory-event.js'

const copy = (value) => JSON.parse(JSON.stringify(value))
const receipt = (status, id, reason = null) => ({ status, id, reason })

/** When, where and how an event was seen can differ between deliveries of one fact. */
export function trajectoryFact({
  source: _source,
  observedAt: _observedAt,
  provenance: _provenance,
  ...fact
}) {
  return canonicalJson(fact)
}

function eventPosition({ id, scope, source }) {
  return {
    id,
    project: scope.project,
    host: scope.host,
    source: source.id,
    epoch: source.epoch,
    sequence: source.sequence
  }
}

function createSequenceLedger(limit) {
  const streams = new Map()
  let ranges = 0
  let untracked = 0
  return {
    see({ project, host, source, epoch, sequence }) {
      if (typeof sequence !== 'number') {
        return
      }
      const key = JSON.stringify([project, host, source, epoch])
      const seen = streams.get(key)?.seen ?? []
      let at = seen.length
      while (at > 0 && seen[at - 1][0] > sequence) {
        at -= 1
      }
      const before = seen[at - 1]
      const after = seen[at]
      if (before && before[1] >= sequence) {
        return
      }
      const joinsBefore = before?.[1] === sequence - 1
      const joinsAfter = after?.[0] === sequence + 1
      if (joinsBefore && joinsAfter) {
        before[1] = after[1]
        seen.splice(at, 1)
        ranges -= 1
      } else if (joinsBefore) {
        before[1] = sequence
      } else if (joinsAfter) {
        after[0] = sequence
      } else if (ranges >= limit) {
        untracked += 1
      } else {
        seen.splice(at, 0, [sequence, sequence])
        streams.set(key, { project, host, source, epoch, seen })
        ranges += 1
      }
    },
    untracked: () => untracked,
    missing: () =>
      [...streams.values()].flatMap(({ seen, ...stream }) =>
        seen.flatMap(([from], index) => {
          const next = index === 0 ? 1 : seen[index - 1][1] + 1
          return from > next ? [{ ...stream, from: next, to: from - 1 }] : []
        })
      )
  }
}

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
    if (!current || event.revision > current.event.revision) {
      hold(key, event)
      return receipt(current ? 'revised' : 'accepted', event.id)
    }
    if (event.revision < current.event.revision) {
      return receipt('superseded', event.id)
    }
    if (trajectoryFact(event) === trajectoryFact(current.event)) {
      return receipt('duplicate', event.id)
    }
    counts.conflicts += 1
    return receipt('rejected', event.id, 'revision_conflict')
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
    }
  }
}
