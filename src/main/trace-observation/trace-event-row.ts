import { z } from 'zod'
import { readTrajectoryEvent } from '../../packages/plugin-sdk/trajectory'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import type { HeldTraceEvent } from './trace-store-adapter'

export const integer = (row: SqliteRow, name: string): number => z.number().parse(row[name])

/** Reads `position`, `received_at` and `body`. */
export function heldTraceEvent(row: SqliteRow): HeldTraceEvent {
  const read = readTrajectoryEvent(JSON.parse(z.string().parse(row.body)))
  if (read.status !== 'read') {
    throw new Error('trace_event_unreadable')
  }
  return {
    position: integer(row, 'position'),
    receivedAt: integer(row, 'received_at'),
    event: read.event
  }
}
