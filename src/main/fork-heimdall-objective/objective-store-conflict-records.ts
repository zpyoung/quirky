import type { ObjectiveConflictSchedule } from '../../shared/fork-heimdall-objective/conflict-scheduling'
import {
  ObjectiveConflictRecordSchema,
  type ObjectiveConflictConstraint,
  type ObjectiveConflictRecord,
  type ObjectiveConflictReleaseReason
} from '../../shared/fork-heimdall-objective/conflict-scheduling-types'
import type { ObjectiveDispatchRecord } from '../../shared/fork-heimdall-objective/parallel-types'
import type { ObjectiveDatabase } from './objective-database'
import { runObjectiveMutation } from './objective-database-transaction'
import { parseJson } from './objective-store-data'
import { allRows, type ObjectiveStoreQueries } from './objective-store-queries'

const CONFLICT_RECORDS_LISTED_MAX = 8

type ConflictRow = {
  revision_id: string
  task_key: string
  writer_task_key: string
  writer_attempt_fingerprint: string
  strength: string
  writer_path_source: string
  paths_json: string
  mode: string
  since_ms: number
  released_at_ms: number | null
  release_reason: string | null
}

const CONFLICT_COLUMNS = `revision_id, task_key, writer_task_key, writer_attempt_fingerprint,
  strength, writer_path_source, paths_json, mode, since_ms, released_at_ms, release_reason`

const PathsSchema = ObjectiveConflictRecordSchema.shape.paths

function reportedPaths(record: ObjectiveDispatchRecord | undefined): string[] | null {
  return record?.report?.filesModified ?? null
}

function conflictRecord(
  row: ConflictRow,
  dispatches: readonly ObjectiveDispatchRecord[]
): ObjectiveConflictRecord {
  return ObjectiveConflictRecordSchema.parse({
    revisionId: row.revision_id,
    taskKey: row.task_key,
    writerTaskKey: row.writer_task_key,
    writerAttemptFingerprint: row.writer_attempt_fingerprint,
    strength: row.strength,
    writerPathSource: row.writer_path_source,
    paths: parseJson(PathsSchema, row.paths_json, 'conflict paths'),
    mode: row.mode,
    sinceMs: row.since_ms,
    releasedAtMs: row.released_at_ms,
    releaseReason: row.release_reason,
    taskChangedPaths: reportedPaths(
      dispatches.findLast(
        (dispatch) =>
          dispatch.revisionId === row.revision_id &&
          dispatch.taskKey === row.task_key &&
          dispatch.report !== null
      )
    ),
    writerChangedPaths: reportedPaths(
      dispatches.find((dispatch) => dispatch.attemptFingerprint === row.writer_attempt_fingerprint)
    )
  })
}

function sameConstraint(
  record: ObjectiveConflictRecord,
  constraint: ObjectiveConflictConstraint
): boolean {
  return (
    record.taskKey === constraint.taskKey &&
    record.writerAttemptFingerprint === constraint.writerAttemptFingerprint
  )
}

function settledReason(
  record: ObjectiveConflictRecord,
  dispatches: readonly ObjectiveDispatchRecord[]
): ObjectiveConflictReleaseReason | null {
  const writer = dispatches.find(
    (dispatch) => dispatch.attemptFingerprint === record.writerAttemptFingerprint
  )
  if (writer?.state === 'applied') {
    return 'writer-applied'
  }
  if (writer?.state === 'failed') {
    return 'writer-failed'
  }
  if (writer?.state === 'discarded') {
    // a conflict resolver discards the record it takes over
    const takenOver = dispatches.some(
      (dispatch) =>
        dispatch.revisionId === writer.revisionId &&
        dispatch.taskKey === writer.taskKey &&
        dispatch.createdAtMs >= writer.createdAtMs &&
        dispatch.attemptFingerprint !== writer.attemptFingerprint &&
        dispatch.state !== 'discarded' &&
        dispatch.state !== 'failed'
    )
    return takenOver ? 'writer-replaced' : 'writer-cancelled'
  }
  // a shadow hold stays open past its task's dispatch: it measures the wait that did not happen
  const taskDispatched = dispatches.some(
    (dispatch) =>
      dispatch.revisionId === record.revisionId &&
      dispatch.taskKey === record.taskKey &&
      dispatch.createdAtMs >= record.sinceMs
  )
  return record.strength === 'prefer-later' && taskDispatched ? 'task-dispatched' : null
}

/** Durable record of predicted waits; diagnostics and measurement only, never a scheduling input. */
export class ObjectiveStoreConflictRecords {
  constructor(
    private readonly database: ObjectiveDatabase,
    private readonly queries: ObjectiveStoreQueries
  ) {}

  /** The newest waits, open ones first. */
  list(watcherId: string): ObjectiveConflictRecord[] {
    return this.select(
      watcherId,
      `ORDER BY released_at_ms IS NOT NULL, since_ms DESC, task_key, writer_attempt_fingerprint
       LIMIT ${CONFLICT_RECORDS_LISTED_MAX}`
    )
  }

  /** Closes waits whose writer finished, or all of them once scheduling is off. */
  settle(args: {
    watcherId: string
    revisionId: string | null
    /** The snapshot being decided on: newer rows would close waits it still predicts. */
    dispatches: readonly ObjectiveDispatchRecord[]
    off: boolean
    atMs: number
  }): void {
    if (this.database.isReadOnly()) {
      return
    }
    for (const record of this.open(args.watcherId)) {
      const reason = args.off
        ? 'scheduling-off'
        : (settledReason(record, args.dispatches) ??
          (record.revisionId === args.revisionId ? null : 'plan-replaced'))
      if (reason) {
        this.release(args.watcherId, record, reason, args.atMs)
      }
    }
  }

  /** Opens newly predicted waits and withdraws the ones the current plan no longer predicts. */
  record(watcherId: string, schedule: ObjectiveConflictSchedule, atMs: number): void {
    if (this.database.isReadOnly()) {
      return
    }
    const open = this.open(watcherId)
    for (const record of open) {
      const predicted = schedule.constraints.some((constraint) =>
        sameConstraint(record, constraint)
      )
      const reconsidered =
        schedule.readyTaskKeys.includes(record.taskKey) ||
        !schedule.planTaskKeys.includes(record.taskKey)
      if (!schedule.liveWriterFingerprints.includes(record.writerAttemptFingerprint)) {
        this.release(watcherId, record, 'writer-failed', atMs)
      } else if (reconsidered && !predicted) {
        this.release(watcherId, record, 'prediction-withdrawn', atMs)
      }
    }
    for (const constraint of schedule.constraints) {
      const existing = open.find((record) => sameConstraint(record, constraint))
      if (
        existing?.mode !== schedule.mode ||
        existing.strength !== constraint.strength ||
        existing.writerPathSource !== constraint.writerPathSource ||
        existing.paths.join('\0') !== constraint.paths.join('\0')
      ) {
        this.upsert(watcherId, schedule, constraint, atMs)
      }
    }
  }

  private open(watcherId: string): ObjectiveConflictRecord[] {
    return this.select(watcherId, 'AND released_at_ms IS NULL ORDER BY since_ms, task_key')
  }

  private select(watcherId: string, tail: string): ObjectiveConflictRecord[] {
    const rows = allRows<ConflictRow>(
      this.database
        .connection()
        .prepare(`SELECT ${CONFLICT_COLUMNS} FROM conflict_wait WHERE watcher_id = ? ${tail}`),
      watcherId
    )
    if (rows.length === 0) {
      return []
    }
    const dispatches = this.queries.listDispatches(watcherId)
    return rows.map((row) => conflictRecord(row, dispatches))
  }

  private release(
    watcherId: string,
    record: ObjectiveConflictRecord,
    reason: ObjectiveConflictReleaseReason,
    atMs: number
  ): void {
    runObjectiveMutation(this.database, (db) => {
      db.prepare(
        `UPDATE conflict_wait SET released_at_ms = ?, release_reason = ?
         WHERE watcher_id = ? AND revision_id = ? AND task_key = ?
           AND writer_attempt_fingerprint = ? AND released_at_ms IS NULL`
      ).run(
        Math.max(atMs, record.sinceMs),
        reason,
        watcherId,
        record.revisionId,
        record.taskKey,
        record.writerAttemptFingerprint
      )
    })
  }

  private upsert(
    watcherId: string,
    schedule: ObjectiveConflictSchedule,
    constraint: ObjectiveConflictConstraint,
    atMs: number
  ): void {
    runObjectiveMutation(this.database, (db) => {
      db.prepare(
        `INSERT INTO conflict_wait (watcher_id, ${CONFLICT_COLUMNS})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
         ON CONFLICT (watcher_id, revision_id, task_key, writer_attempt_fingerprint) DO UPDATE SET
           strength = excluded.strength,
           writer_path_source = excluded.writer_path_source,
           paths_json = excluded.paths_json,
           mode = excluded.mode,
           since_ms = CASE WHEN released_at_ms IS NULL THEN since_ms ELSE excluded.since_ms END,
           released_at_ms = NULL,
           release_reason = NULL`
      ).run(
        watcherId,
        schedule.revisionId,
        constraint.taskKey,
        constraint.writerTaskKey,
        constraint.writerAttemptFingerprint,
        constraint.strength,
        constraint.writerPathSource,
        JSON.stringify(constraint.paths),
        schedule.mode,
        atMs
      )
    })
  }
}
