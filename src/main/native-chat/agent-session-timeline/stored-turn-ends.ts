import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import type Database from '../../sqlite/sync-database'
import { parseJournalRow } from '../agent-session-journal/journal-row-schema'
import { readJournalSessionEpoch } from '../agent-session-journal/journal-row-table'

const SELECT_TURN_ROWS = `SELECT row_json FROM journal_rows WHERE session_id = ? AND epoch = ?
  AND (row_json LIKE '%"kind":"turn"%' OR row_json LIKE '%"turnLifecycle"%') ORDER BY seq`

/** When each turn of the stored chat ended, oldest first, whether or not anybody has it open. */
export function storedTurnEnds(db: Database.Database, sessionId: string): number[] {
  const epoch = readJournalSessionEpoch(db, sessionId)
  if (epoch === null) {
    return []
  }
  const ends = new Map<string, number>()
  for (const { row_json } of db.prepare(SELECT_TURN_ROWS).all(sessionId, epoch)) {
    const read = parseJournalRow(String(row_json))
    if (!read.ok) {
      continue
    }
    const { row } = read
    for (const written of row.kind === 'lifecycle-batch' ? row.mutations : [row]) {
      const turn = written.kind === 'item' ? readAgentJournalTurn(written.body) : null
      if (written.kind === 'item' && turn && turn.state !== 'running') {
        // A later row can add to a turn that ended long before.
        ends.set(
          written.itemId,
          Math.min(turn.completedAt ?? row.ts, ends.get(written.itemId) ?? Infinity)
        )
      }
    }
  }
  return [...ends.values()].toSorted((left, right) => left - right)
}
