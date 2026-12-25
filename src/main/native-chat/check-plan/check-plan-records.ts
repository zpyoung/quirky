// What a chat's check plan has to remember across restarts, on the chat journal database: where the
// chat started, what was last approved or proposed, and every result with the inputs it is about.

import type Database from '../../sqlite/sync-database'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'
import type { ApprovedRequirements, CheckSuggestion } from './check-plan-inputs'
import type { RecordedCheck } from './check-verdicts'
import type { WorkspaceCheckInput } from './workspace-check-input'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_check_plans (
  session_id TEXT NOT NULL PRIMARY KEY,
  plan TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS journal_check_results (
  session_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  record TEXT NOT NULL,
  PRIMARY KEY (session_id, record_id)
);
`
const RESULTS_PER_CHAT = 400

type CheckPlanBaseline = {
  /** quirky.yaml as the chat started; null when there was none. */
  policyText: string | null
  workspace: WorkspaceCheckInput
}
export type StoredCheckPlan = {
  baseline: CheckPlanBaseline
  /** The last approved requirements a source gave, and when that revision first came. */
  requirements: ApprovedRequirements | null
  requirementsSince: number | null
  suggestions: CheckSuggestion[]
}

export class CheckPlanRecords {
  private prepared: Database.Database | null = null

  constructor(private readonly database: () => JournalHostDatabase) {}

  private db(): Database.Database | null {
    const database = this.database()
    if (database.readOnly || database.isClosed) {
      return null
    }
    const { db } = database
    if (this.prepared !== db) {
      db.exec(SCHEMA)
      this.prepared = db
    }
    return db
  }

  plan(sessionId: string): StoredCheckPlan | null {
    const row = this.db()
      ?.prepare('SELECT plan FROM journal_check_plans WHERE session_id=?')
      .get(sessionId)
    return row ? JSON.parse(String(row.plan)) : null
  }

  savePlan(sessionId: string, plan: StoredCheckPlan): void {
    this.db()
      ?.prepare(
        'INSERT INTO journal_check_plans (session_id, plan) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET plan=excluded.plan'
      )
      .run(sessionId, JSON.stringify(plan))
  }

  /** Oldest first. */
  results(sessionId: string): ({ id: string } & RecordedCheck)[] {
    const rows =
      this.db()
        ?.prepare(
          'SELECT record_id, record FROM journal_check_results WHERE session_id=? ORDER BY rowid'
        )
        .all(sessionId) ?? []
    return rows.map((row) => ({ id: String(row.record_id), ...JSON.parse(String(row.record)) }))
  }

  /** Replaces the record of the same run, so a run is one attempt from start to end. */
  saveResult(sessionId: string, id: string, record: RecordedCheck): void {
    const db = this.db()
    db?.prepare(
      'INSERT INTO journal_check_results (session_id, record_id, record) VALUES (?, ?, ?) ON CONFLICT (session_id, record_id) DO UPDATE SET record=excluded.record'
    ).run(sessionId, id, JSON.stringify(record))
    db?.prepare(
      'DELETE FROM journal_check_results WHERE session_id=? AND rowid NOT IN (SELECT rowid FROM journal_check_results WHERE session_id=? ORDER BY rowid DESC LIMIT ?)'
    ).run(sessionId, sessionId, RESULTS_PER_CHAT)
  }

  /** Drops a purged chat's rows. Throws when it could not, so the caller can try again. */
  forget(sessionId: string): void {
    const db = this.db()
    db?.prepare('DELETE FROM journal_check_plans WHERE session_id=?').run(sessionId)
    db?.prepare('DELETE FROM journal_check_results WHERE session_id=?').run(sessionId)
  }
}
