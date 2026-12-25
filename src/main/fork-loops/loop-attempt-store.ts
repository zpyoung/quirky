import { z } from 'zod'
import { LoopAttemptSchema, type LoopAttempt } from '../../shared/fork-loops/loop-attempt'
import { writeLoopRecords, type LoopRecordsDatabase } from './loop-database-write'

const AttemptRowSchema = z.object({ attempt_json: z.string() })
const CountRowSchema = z.object({ count: z.number() })

type StoredLoopAttempts = {
  /** Oldest first. */
  attempts: LoopAttempt[]
  /** Older rows, and rows a newer build wrote that this one can't read. */
  omitted: number
}

function readAttempt(json: string): LoopAttempt | null {
  try {
    return LoopAttemptSchema.safeParse(JSON.parse(json)).data ?? null
  } catch {
    return null
  }
}

/** Keeps every attempt of a loop, also after its iterations are pruned. */
export class LoopAttemptStore {
  constructor(private readonly database: LoopRecordsDatabase) {}

  /**
   * Writes the attempt, replacing an earlier record of the same one. Rewrite only a loop's newest:
   * loop history looks at no other to notice a change.
   */
  save(attempt: LoopAttempt, now: number): void {
    writeLoopRecords(this.database, (db) =>
      db
        .prepare(
          `INSERT INTO loop_attempts (loop_id, n, attempt, disposition, attempt_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (loop_id, n, attempt) DO UPDATE SET
             disposition = excluded.disposition, attempt_json = excluded.attempt_json`
        )
        .run(
          attempt.loopId,
          attempt.n,
          attempt.attempt,
          attempt.disposition,
          JSON.stringify(attempt),
          now
        )
    )
  }

  /** How many notes from the user the prompts of iteration `n` carried. */
  countSteerNotes(loopId: string, n: number): number {
    const row = this.database
      .connection()
      .prepare(
        'SELECT COUNT(*) AS count FROM steer_notes WHERE loop_id = ? AND consumed_by_iteration = ?'
      )
      .get(loopId, n)
    return CountRowSchema.parse(row).count
  }

  list(loopId: string, limit: number): StoredLoopAttempts {
    const db = this.database.connection()
    const { count } = CountRowSchema.parse(
      db.prepare('SELECT COUNT(*) AS count FROM loop_attempts WHERE loop_id = ?').get(loopId)
    )
    const attempts = db
      .prepare(
        `SELECT attempt_json FROM loop_attempts WHERE loop_id = ?
         ORDER BY n DESC, attempt DESC LIMIT ?`
      )
      .all(loopId, limit)
      .flatMap((row) => {
        const attempt = readAttempt(AttemptRowSchema.parse(row).attempt_json)
        return attempt ? [attempt] : []
      })
      .toReversed()
    return { attempts, omitted: count - attempts.length }
  }
}
