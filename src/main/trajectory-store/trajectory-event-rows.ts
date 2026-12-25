import { createHash } from 'node:crypto'
import {
  isTrajectoryUnknown,
  readTrajectoryEvent,
  type TrajectoryEvent,
  type TrajectoryPurgeScope,
  type TrajectoryRead
} from '../../packages/plugin-sdk/trajectory'

const SERVICE = 'quirky-trajectory'
const EVENT = "attributes->'quirky.event'"
const POSITION = "attributes->'quirky.position'"
const OWN_ROWS = `attributes->'service.name' = '${SERVICE}'`

const KINDS: Partial<Record<TrajectoryEvent['type'], string>> = {
  launch: 'AGENT',
  child: 'AGENT',
  usage: 'LLM',
  tool: 'TOOL'
}

const digest = (parts: readonly string[], length: number): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, length)

/** One row per event. The same event always has the same IDs, so a repeated write replaces itself. */
export function rowIds({ id, scope }: TrajectoryEvent): { traceId: string; spanId: string } {
  const { project, host, run, attempt } = scope
  return {
    traceId: digest([project, host, run, attempt], 32),
    spanId: digest([project, host, id], 16)
  }
}

function statusCode(event: TrajectoryEvent): number {
  if (!('outcome' in event) || isTrajectoryUnknown(event.outcome)) {
    return 0
  }
  return event.outcome === 'success' ? 1 : 2
}

const text = (key: string, value: string) => ({ key, value: { stringValue: value } })
const integer = (key: string, value: number) => ({ key, value: { intValue: String(value) } })

export type PositionedEvent = { event: TrajectoryEvent; position: number }

export function ingestPayload(rows: readonly PositionedEvent[]): unknown {
  const spans = rows.map(({ event, position }) => {
    // Equal start times leave TRAJECTORY steps unordered, and `observedAt` never orders events.
    const time = `${position}000`
    return {
      ...rowIds(event),
      name: event.type,
      startTimeUnixNano: time,
      endTimeUnixNano: time,
      status: { code: statusCode(event) },
      attributes: [
        text('openinference.span.kind', KINDS[event.type] ?? 'CHAIN'),
        text('project_id', event.scope.project),
        text('quirky.host', event.scope.host),
        text('quirky.run', event.scope.run),
        text('quirky.source', event.source.id),
        text('quirky.epoch', event.source.epoch),
        ...(isTrajectoryUnknown(event.source.sequence)
          ? []
          : [integer('quirky.sequence', event.source.sequence)]),
        integer('quirky.position', position),
        text('quirky.event', JSON.stringify(event)),
        integer('_version', event.revision)
      ]
    }
  })
  const resource = { attributes: [text('service.name', SERVICE)] }
  return { resourceSpans: [{ resource, scopeSpans: [{ spans }] }] }
}

/** For values from outside. The contract's identifiers can't hold a quote, and this proves it. */
function literal(value: string): string {
  if (!/^[A-Za-z0-9:._-]{1,128}$/.test(value)) {
    throw new RangeError('Not a trajectory identifier')
  }
  return `'${value}'`
}

function scopeFilter({ project, host, run }: TrajectoryPurgeScope): string {
  return [
    `project_id = ${literal(project)}`,
    `attributes->'quirky.host' = ${literal(host)}`,
    OWN_ROWS,
    ...(run === null ? [] : [`attributes->'quirky.run' = ${literal(run)}`])
  ].join(' AND ')
}

export function pageQuery(scope: TrajectoryPurgeScope, after: number, limit: number): string {
  return (
    `SELECT ${POSITION} AS position, ${EVENT} AS event FROM spans WHERE ${scopeFilter(scope)}` +
    ` AND ${POSITION} > ${after} ORDER BY ${POSITION} LIMIT ${limit}`
  )
}

export function heldQuery(scope: TrajectoryPurgeScope, spanIds: readonly string[]): string {
  const ids = spanIds.map(literal).join(', ')
  return `SELECT ${EVENT} AS event FROM spans WHERE ${scopeFilter(scope)} AND span_id IN (${ids})`
}

export function countQuery(scope: TrajectoryPurgeScope): string {
  return `SELECT COUNT(*) AS n FROM spans WHERE ${scopeFilter(scope)}`
}

/** Newest position and row count over every scope. */
export const TOTALS_QUERY = `SELECT MAX(${POSITION}) AS position, COUNT(*) AS n FROM spans WHERE ${OWN_ROWS}`

/** Which sequences arrived, for the part of coverage a restart forgets. */
export const SEQUENCES_QUERY =
  "SELECT span_id AS id, project_id AS project, attributes->'quirky.host' AS host," +
  " attributes->'quirky.source' AS source, attributes->'quirky.epoch' AS epoch," +
  ` attributes->'quirky.sequence' AS sequence FROM spans WHERE ${OWN_ROWS}` +
  " AND attributes->'quirky.sequence' > 0"

export function purgeStatement(scope: TrajectoryPurgeScope): string {
  return `DELETE FROM spans WHERE ${scopeFilter(scope)}`
}

/** Deletes single rows by both IDs, because a revision under another attempt keeps the span ID. */
export function deleteRowsStatement(events: readonly TrajectoryEvent[]): string {
  const rows = events
    .map(rowIds)
    .map(
      ({ traceId, spanId }) => `(trace_id = ${literal(traceId)} AND span_id = ${literal(spanId)})`
    )
  return `DELETE FROM spans WHERE ${OWN_ROWS} AND (${rows.join(' OR ')})`
}

/** `pattern` is written by Quirky, never by a caller. */
export function matchQuery(scope: TrajectoryPurgeScope, pattern: string): string {
  return `SELECT DISTINCT trace_id FROM spans WHERE ${scopeFilter(scope)} AND TRAJECTORY '${pattern}' LIMIT 2`
}

/** A stored row is outside data too: another version of Quirky, or anyone with the key, wrote it. */
export function readRow(row: Record<string, unknown>): TrajectoryRead {
  try {
    return readTrajectoryEvent(typeof row.event === 'string' ? JSON.parse(row.event) : null)
  } catch {
    return { status: 'rejected', reason: 'malformed_event' }
  }
}

export function numberIn(row: Record<string, unknown> | undefined, name: string): number {
  const value = row?.[name]
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : 0
}
