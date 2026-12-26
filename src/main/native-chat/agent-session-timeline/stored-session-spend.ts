import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import { agentSessionSpend, type AgentSessionSpend } from '../../../shared/agent-session-spend'
import type Database from '../../sqlite/sync-database'
import { parseJournalRow } from '../agent-session-journal/journal-row-schema'
import { readJournalSessionEpoch } from '../agent-session-journal/journal-row-table'

const SELECT_TURN_ROWS = `SELECT row_json FROM journal_rows WHERE session_id = ? AND epoch = ?
  AND (row_json LIKE '%"kind":"turn"%' OR row_json LIKE '%"turnLifecycle"%'
    OR row_json LIKE '%"kind":"tombstone"%') ORDER BY seq`

/** What the stored chat's turns say that it cost, whether or not anybody has it open. */
export function storedSessionSpend(db: Database.Database, sessionId: string): AgentSessionSpend {
  const epoch = readJournalSessionEpoch(db, sessionId)
  const rows = epoch === null ? [] : db.prepare(SELECT_TURN_ROWS).all(sessionId, epoch)
  const items = new Map<string, Pick<AgentJournalRenderItem, 'agentId' | 'body'>>()
  for (const { row_json } of rows) {
    const read = parseJournalRow(String(row_json))
    if (!read.ok) {
      continue
    }
    const { row } = read
    for (const written of row.kind === 'lifecycle-batch' ? row.mutations : [row]) {
      if (written.kind === 'tombstone') {
        items.delete(written.itemId)
      } else if (written.kind === 'item') {
        items.set(written.itemId, written)
      }
    }
  }
  return agentSessionSpend([...items.values()])
}
