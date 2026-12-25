import { readAgentJournalTurn } from '../../../shared/agent-session-turn-record'
import type Database from '../../sqlite/sync-database'
import { parseJournalRow } from '../agent-session-journal/journal-row-schema'
import { readJournalSessionEpoch } from '../agent-session-journal/journal-row-table'

const SELECT_TURN_ROWS = `SELECT row_json FROM journal_rows WHERE session_id = ? AND epoch = ?
  AND (row_json LIKE '%"kind":"turn"%' OR row_json LIKE '%"turnLifecycle"%'
    OR row_json LIKE '%"kind":"switch"%') ORDER BY seq`

/** `segmentId` is the agent's stretch of the chat that held the turn. Null in a chat with only one. */
export type StoredTurnEnd = { at: number; segmentId: string | null }

/** When each turn of the stored chat ended, oldest first, whether or not anybody has it open. */
export function storedTurnEnds(db: Database.Database, sessionId: string): StoredTurnEnd[] {
  const epoch = readJournalSessionEpoch(db, sessionId)
  if (epoch === null) {
    return []
  }
  const ends = new Map<string, number>()
  const segments = new Map<string, string | null>()
  const switches = new Set<string>()
  let segmentId: string | null = null
  let firstSegmentId: string | null = null
  for (const { row_json } of db.prepare(SELECT_TURN_ROWS).all(sessionId, epoch)) {
    const read = parseJournalRow(String(row_json))
    if (!read.ok) {
      continue
    }
    const { row } = read
    for (const written of row.kind === 'lifecycle-batch' ? row.mutations : [row]) {
      if (written.kind !== 'item') {
        continue
      }
      const { itemId, body } = written
      if (body.kind === 'switch') {
        // It is written again once its handoff was sent, and still stands where it first did.
        if (!switches.has(itemId)) {
          switches.add(itemId)
          firstSegmentId ??= body.fromSegmentId
          segmentId = body.toSegmentId
        }
        continue
      }
      const turn = readAgentJournalTurn(body)
      if (turn && !segments.has(itemId)) {
        segments.set(itemId, segmentId)
      }
      if (turn && turn.state !== 'running') {
        // A later row can add to a turn that ended long before.
        ends.set(itemId, Math.min(turn.completedAt ?? row.ts, ends.get(itemId) ?? Infinity))
      }
    }
  }
  return [...ends]
    .map(([itemId, at]) => ({ at, segmentId: segments.get(itemId) ?? firstSegmentId }))
    .toSorted((left, right) => left.at - right.at)
}
