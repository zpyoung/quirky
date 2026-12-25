import { z } from 'zod'
import type { RefereeRecord } from '../../packages/plugin-sdk/referee'
import type { LoopAttempt } from '../../shared/fork-loops/loop-checkpoint'
import { RefereeRecordSchema } from '../../shared/fork-loops/loop-referee'
import type Database from '../sqlite/sync-database'
import type { LoopDatabase } from './loop-database'
import { parseJson } from './loop-json-columns'
import { writeLoopRecords } from './loop-database-write'

/** What was advised after one attempt, and what became of it. */
export type LoopRefereeAdvice = LoopAttempt & { seq: number; record: RefereeRecord }

const RowSchema = z.object({
  seq: z.number(),
  n: z.number(),
  attempt: z.number(),
  record_json: z.string()
})

/** Every piece of progress advice a loop got, whether or not it was acted on. */
export class LoopRefereeRecords {
  constructor(private readonly database: LoopDatabase) {}

  add(loopId: string, { n, attempt }: LoopAttempt, record: RefereeRecord): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare(
        `INSERT INTO referee_advice (loop_id, seq, n, attempt, record_json)
         SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ? FROM referee_advice WHERE loop_id = ?`
      ).run(loopId, n, attempt, JSON.stringify(record), loopId)
    })
  }

  update(loopId: string, seq: number, record: RefereeRecord): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare('UPDATE referee_advice SET record_json = ? WHERE loop_id = ? AND seq = ?').run(
        JSON.stringify(record),
        loopId,
        seq
      )
    })
  }

  /** Oldest first; a negative `newest` keeps them all. */
  list(loopId: string, newest = -1): LoopRefereeAdvice[] {
    return this.database
      .connection()
      .prepare(
        `SELECT seq, n, attempt, record_json FROM referee_advice
         WHERE loop_id = ? ORDER BY seq DESC LIMIT ?`
      )
      .all(loopId, newest)
      .map((raw) => {
        const { seq, n, attempt, record_json } = RowSchema.parse(raw)
        return { seq, n, attempt, record: parseJson(RefereeRecordSchema, record_json) }
      })
      .toReversed()
  }
}

/** Drops what ended loops were advised about iterations that are no longer kept. */
export function pruneRefereeAdvice(db: Database.Database): void {
  db.exec(
    `DELETE FROM referee_advice
     WHERE loop_id IN (SELECT id FROM loops WHERE state IN ('completed', 'stopped'))
       AND NOT EXISTS (
         SELECT 1 FROM iterations
         WHERE iterations.loop_id = referee_advice.loop_id
           AND iterations.n = referee_advice.n AND iterations.attempt = referee_advice.attempt
       )`
  )
}
