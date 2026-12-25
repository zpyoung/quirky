import { z } from 'zod'
import type { HandoffManifest } from '../../packages/plugin-sdk/handoff'
import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import { HandoffManifestSchema } from '../../shared/fork-loops/loop-handoff'
import type Database from '../sqlite/sync-database'
import type { LoopDatabase } from './loop-database'
import { parseJson } from './loop-json-columns'
import { writeLoopRecords } from './loop-database-write'

/**
 * How far a start got. A worker in `launched` was sent nothing, so it can still be used; from
 * `sending` on it may have the prompt, so it can only be replaced.
 */
const HandoffStateSchema = z.enum(['prepared', 'launched', 'sending', 'sent'])
export type LoopHandoffState = z.infer<typeof HandoffStateSchema>

export type LoopHandoffRecord = LoopAttempt & {
  state: LoopHandoffState
  manifest: HandoffManifest
  /** The session it uses; null until there is one. */
  paneKey: string | null
  /** The replaced session, when the host couldn't confirm that it closed. */
  unclosedPaneKey: string | null
  /** The user's notes in the prompt; they return to the queue if this attempt doesn't settle. */
  steerNoteIds: string[]
}

const RowSchema = z.object({
  n: z.number(),
  attempt: z.number(),
  state: HandoffStateSchema,
  manifest_json: z.string(),
  pane_key: z.string().nullable(),
  unclosed_pane_key: z.string().nullable(),
  steer_note_ids_json: z.string()
})

function toRecord(raw: unknown): LoopHandoffRecord {
  const row = RowSchema.parse(raw)
  return {
    n: row.n,
    attempt: row.attempt,
    state: row.state,
    manifest: parseJson(HandoffManifestSchema, row.manifest_json),
    paneKey: row.pane_key,
    unclosedPaneKey: row.unclosed_pane_key,
    steerNoteIds: parseJson(z.array(z.string()), row.steer_note_ids_json)
  }
}

/** What each worker of a loop inherited, and how far its start got before anything interrupted it. */
export class LoopHandoffRecords {
  constructor(private readonly database: LoopDatabase) {}

  save(loopId: string, record: LoopHandoffRecord): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare(
        `INSERT OR REPLACE INTO handoffs (loop_id, n, attempt, state, manifest_json, pane_key,
           unclosed_pane_key, steer_note_ids_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        loopId,
        record.n,
        record.attempt,
        record.state,
        JSON.stringify(record.manifest),
        record.paneKey,
        record.unclosedPaneKey,
        JSON.stringify(record.steerNoteIds)
      )
    })
  }

  /** Oldest first. */
  list(loopId: string): LoopHandoffRecord[] {
    return this.database
      .connection()
      .prepare(
        `SELECT n, attempt, state, manifest_json, pane_key, unclosed_pane_key, steer_note_ids_json
         FROM handoffs WHERE loop_id = ? ORDER BY n, attempt`
      )
      .all(loopId)
      .map(toRecord)
  }

  /** Puts notes back in the queue at their old place. Repeating it changes nothing. */
  releaseSteerNotes(loopId: string, ids: readonly string[]): void {
    if (ids.length === 0) {
      return
    }
    writeLoopRecords(this.database, (db) => {
      const release = db.prepare(
        'UPDATE steer_notes SET consumed_by_iteration = NULL WHERE loop_id = ? AND id = ?'
      )
      for (const id of ids) {
        release.run(loopId, id)
      }
    })
  }
}

/** Drops what ended loops recorded for iterations that are no longer kept. */
export function pruneHandoffs(db: Database.Database): void {
  db.exec(
    `DELETE FROM handoffs
     WHERE loop_id IN (SELECT id FROM loops WHERE state IN ('completed', 'stopped'))
       AND NOT EXISTS (
         SELECT 1 FROM iterations
         WHERE iterations.loop_id = handoffs.loop_id
           AND iterations.n = handoffs.n AND iterations.attempt = handoffs.attempt
       )`
  )
}
