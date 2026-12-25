import { z } from 'zod'
import type { LoopCaller } from './loop-caller'
import type { LoopDatabase } from './loop-database'
import { writeLoopRecords } from './loop-database-write'

const ChoiceSchema = z.object({ checkpoint: z.number(), at: z.number() })
type LoopCheckpointChoice = z.infer<typeof ChoiceSchema>

/** The result a person picked for each loop, kept until they pick another or clear it. */
export class LoopCheckpointChoiceStore {
  constructor(
    private readonly database: LoopDatabase,
    private readonly now: () => number = Date.now
  ) {}

  get(loopId: string): LoopCheckpointChoice | null {
    const row = this.database
      .connection()
      .prepare(
        'SELECT checkpoint_seq AS checkpoint, at FROM loop_checkpoint_choices WHERE loop_id = ?'
      )
      .get(loopId)
    return row ? ChoiceSchema.parse(row) : null
  }

  set(loopId: string, checkpoint: number, caller: LoopCaller | undefined): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare(
        `INSERT INTO loop_checkpoint_choices (loop_id, checkpoint_seq, at, by_kind) VALUES (?, ?, ?, ?)
         ON CONFLICT (loop_id) DO UPDATE SET checkpoint_seq = excluded.checkpoint_seq,
           at = excluded.at, by_kind = excluded.by_kind`
      ).run(loopId, checkpoint, this.now(), caller?.kind ?? 'unknown')
    })
  }

  clear(loopId: string): void {
    writeLoopRecords(this.database, (db) => {
      db.prepare('DELETE FROM loop_checkpoint_choices WHERE loop_id = ?').run(loopId)
    })
  }
}
