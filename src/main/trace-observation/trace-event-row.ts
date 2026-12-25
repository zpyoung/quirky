import { z } from 'zod'
import { readTrajectoryEvent, type TrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import type { HeldTraceEvent } from './trace-store-adapter'

export const integer = (row: SqliteRow, name: string): number => z.number().parse(row[name])

export function eventOf(row: SqliteRow): TrajectoryEvent {
  const read = readTrajectoryEvent(JSON.parse(z.string().parse(row.body)))
  if (read.status !== 'read') {
    throw new Error('trace_event_unreadable')
  }
  return read.event
}

/** An unreadable block costs the event nothing else. */
export function withStoredContext(event: TrajectoryEvent, row: SqliteRow): TrajectoryEvent {
  const context: unknown = JSON.parse(z.string().parse(row.body))
  const read = readTrajectoryEvent({ ...event, context })
  return read.status === 'read' ? read.event : event
}

/** Reads `position`, `received_at` and `body`. */
export function heldTraceEvent(row: SqliteRow): HeldTraceEvent {
  return {
    position: integer(row, 'position'),
    receivedAt: integer(row, 'received_at'),
    event: eventOf(row)
  }
}
