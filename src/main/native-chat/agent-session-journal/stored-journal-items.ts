// A few of a stored chat's rows, for a reader that asks whether or not anybody has the chat open.
// `replayJournal` reads all of them.

import type { AgentJournalRenderItem } from '../../../shared/agent-session-journal-types'
import type Database from '../../sqlite/sync-database'
import { applyJournalRow, createJournalReducerState } from './journal-reducer'
import { parseJournalRow, type JournalRow } from './journal-row-schema'
import { readJournalRowsHolding, readJournalSessionEpoch } from './journal-row-table'

const TOMBSTONE = '"kind":"tombstone"'

/** The live epoch's rows whose JSON holds any of `fragments`, oldest first, without those this
 *  build can't read. */
export function storedJournalRows(
  db: Database.Database,
  sessionId: string,
  fragments: readonly string[]
): JournalRow[] {
  const epoch = readJournalSessionEpoch(db, sessionId)
  const rows = epoch === null ? [] : readJournalRowsHolding(db, sessionId, epoch, fragments)
  return rows.flatMap(({ rowJson }) => {
    const read = parseJournalRow(rowJson)
    return read.ok ? [read.row] : []
  })
}

/** What those rows leave of their items now. `fragments` must be in every revision of an item. */
export function storedJournalItems(
  db: Database.Database,
  sessionId: string,
  fragments: readonly string[]
): AgentJournalRenderItem[] {
  const rows = storedJournalRows(db, sessionId, [...fragments, TOMBSTONE])
  const state = createJournalReducerState(sessionId, rows[0]?.epoch ?? '')
  for (const row of rows) {
    applyJournalRow(state, row)
  }
  return [...state.items.values()]
}
