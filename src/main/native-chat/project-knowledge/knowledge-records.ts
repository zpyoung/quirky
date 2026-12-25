// A project's knowledge on the chat journal database. A deleted entry leaves only its id, so a change
// that is repeated late can't bring it back, and nothing of its words stays in the file.

import type Database from '../../sqlite/sync-database'
import type {
  KnowledgeCondition,
  KnowledgeConfidence,
  KnowledgeEvent,
  KnowledgeEvidence,
  KnowledgeKind,
  KnowledgeResource,
  KnowledgeScope,
  KnowledgeSourceState,
  KnowledgeStatus
} from '../../../shared/project-knowledge/project-knowledge'
import type { JournalHostDatabase } from '../agent-session-journal/journal-host-database'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS journal_knowledge_entries (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  entry TEXT NOT NULL,
  PRIMARY KEY (host_id, project_key, entry_id)
);
CREATE TABLE IF NOT EXISTS journal_knowledge_history (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  event TEXT NOT NULL,
  PRIMARY KEY (host_id, project_key, entry_id, seq)
);
CREATE TABLE IF NOT EXISTS journal_knowledge_projects (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  repo_ids TEXT NOT NULL,
  PRIMARY KEY (host_id, project_key)
);
`
const EVENTS_PER_ENTRY = 100

/** `digest` is the file as it was when the entry came to be: its content, or why there was none. */
export type StoredCondition =
  | Extract<KnowledgeCondition, { kind: 'symbol-gone' }>
  | (Extract<KnowledgeCondition, { kind: 'file-changed' }> & { digest: string })

/** A person stood behind the entry in this workspace. `accepted` has what was wrong with a condition
 *  there and then, by condition, so it stays in force for every other workspace. */
export type KnowledgeConfirmation = {
  workspaceId: string
  at: number
  accepted: Record<string, string>
  /** The files that were there, when its check had ended on them. */
  input?: string
}

/** The last thing a source said. `original` is the content the entry stands for, and `accepted` is
 *  whether a person has since said the entry is still true. */
export type StoredSource = {
  state: KnowledgeSourceState
  revision: string | null
  digest: string | null
  original: string | null
  accepted: boolean
}

export type StoredKnowledge = {
  id: string
  revision: number
  status: KnowledgeStatus
  basis: 'approved' | 'verified' | null
  kind: KnowledgeKind
  text: string
  scope: KnowledgeScope
  confidence: KnowledgeConfidence
  conditions: StoredCondition[]
  origin: { by: 'person' | 'agent'; at: number; sessionId: string; workspaceId: string }
  /** The check of the chat it came from that has to show it. */
  checkId?: string
  evidence?: KnowledgeEvidence
  /** The last one of each workspace. */
  confirmations: KnowledgeConfirmation[]
  resource?: KnowledgeResource
  source?: StoredSource
  /** Instructions someone found it to go against, in their own words. */
  conflicts: { where: string; quote: string }[]
  supersedes?: string
  supersededBy?: string
}

/** One project of one host. `key` is `project:<id>` or `folder:<id>`. */
export type KnowledgeProject = {
  host: string
  key: string
  name: string
  /** What survives a change of the project's own id. */
  repoIds: readonly string[]
  isLive(key: string): boolean
}
type Owner = Pick<KnowledgeProject, 'host' | 'key'>

export class KnowledgeRecords {
  private prepared: Database.Database | null = null
  /** A delete whose old pages may still be in the write-ahead log. */
  private scrubOwed = false

  constructor(private readonly database: () => JournalHostDatabase) {}

  /** Null while the database can't take a write. */
  private open(): JournalHostDatabase | null {
    const database = this.database()
    if (database.readOnly || database.isClosed) {
      return null
    }
    const { db } = database
    if (this.prepared !== db) {
      db.exec(SCHEMA)
      this.prepared = db
    }
    this.clearLog(db)
    return database
  }

  /** One change, whole or not at all; undefined when the database can't take it. */
  change<T>(project: KnowledgeProject, run: (rows: KnowledgeRows) => T): T | undefined {
    return this.write((db) => {
      const rows = new KnowledgeRows(db, project, () => (this.scrubOwed = true))
      rows.follow(project)
      return run(rows)
    })
  }

  /** Drops a project whose key is never used again, words and all, for every host. */
  forget(key: string): void {
    this.write((db) => {
      const tables = ['entries', 'history', 'projects'].map((name) => `journal_knowledge_${name}`)
      for (const table of tables) {
        db.prepare(`DELETE FROM ${table} WHERE project_key=?`).run(key)
      }
      this.scrubOwed = true
    })
  }

  private write<T>(run: (db: Database.Database) => T): T | undefined {
    const database = this.open()
    if (!database) {
      return undefined
    }
    const { db } = database
    const before = Number(db.pragma('secure_delete', { simple: true }) ?? 0)
    // Every write, not only a delete: a row that grows leaves its old words behind in the file.
    db.pragma('secure_delete = ON')
    try {
      return database.transaction(run)
    } finally {
      db.pragma(`secure_delete = ${before}`)
      this.clearLog(db)
    }
  }

  read<T>(project: KnowledgeProject, run: (rows: KnowledgeRows) => T): T | undefined {
    const database = this.open()
    if (!database) {
      return undefined
    }
    const rows = new KnowledgeRows(database.db, project)
    return rows.isBehind(project) ? this.change(project, run) : run(rows)
  }

  private clearLog(db: Database.Database): void {
    if (this.scrubOwed && !db.isTransaction) {
      this.scrubOwed = Number(db.pragma('wal_checkpoint(TRUNCATE)', { simple: true }) ?? 1) !== 0
    }
  }
}

class KnowledgeRows {
  constructor(
    private readonly db: Database.Database,
    private readonly owner: Owner,
    private readonly onScrubbed: () => void = () => {}
  ) {}

  /** Oldest first, without the deleted ones. */
  all(): StoredKnowledge[] {
    const { host, key } = this.owner
    return this.db
      .prepare(
        `SELECT entry FROM journal_knowledge_entries
         WHERE host_id=? AND project_key=? AND deleted=0 ORDER BY rowid`
      )
      .all(host, key)
      .map((row): StoredKnowledge => JSON.parse(String(row.entry)))
  }

  /** Whether this id was ever used here, by an entry since deleted too. */
  hasUsed(id: string): boolean {
    const { host, key } = this.owner
    return (
      this.db
        .prepare(
          'SELECT 1 FROM journal_knowledge_entries WHERE host_id=? AND project_key=? AND entry_id=?'
        )
        .get(host, key, id) !== undefined
    )
  }

  /** `event` is null for what is no news to a person. */
  save(entry: StoredKnowledge, event: Omit<KnowledgeEvent, 'revision'> | null): void {
    const { host, key } = this.owner
    this.db
      .prepare(
        `INSERT INTO journal_knowledge_entries (host_id, project_key, entry_id, entry)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (host_id, project_key, entry_id) DO UPDATE SET entry=excluded.entry`
      )
      .run(host, key, entry.id, JSON.stringify(entry))
    if (event) {
      this.addEvent(entry.id, { ...event, revision: entry.revision })
    }
  }

  private addEvent(id: string, event: KnowledgeEvent): void {
    const { host, key } = this.owner
    this.db
      .prepare(
        `INSERT INTO journal_knowledge_history (host_id, project_key, entry_id, seq, event)
         SELECT ?, ?, ?, COALESCE(MAX(seq), 0) + 1, ? FROM journal_knowledge_history
         WHERE host_id=? AND project_key=? AND entry_id=?`
      )
      .run(host, key, id, JSON.stringify(event), host, key, id)
    this.db
      .prepare(
        `DELETE FROM journal_knowledge_history
         WHERE host_id=? AND project_key=? AND entry_id=? AND seq <= (
           SELECT MAX(seq) - ? FROM journal_knowledge_history
           WHERE host_id=? AND project_key=? AND entry_id=?)`
      )
      .run(host, key, id, EVENTS_PER_ENTRY, host, key, id)
  }

  history(id: string): KnowledgeEvent[] {
    const { host, key } = this.owner
    return this.db
      .prepare(
        `SELECT event FROM journal_knowledge_history
         WHERE host_id=? AND project_key=? AND entry_id=? ORDER BY seq`
      )
      .all(host, key, id)
      .map((row): KnowledgeEvent => JSON.parse(String(row.event)))
  }

  /** Its id stays and its words don't, in the entry or in its history. */
  scrub(id: string): void {
    const { host, key } = this.owner
    this.db
      .prepare(
        `UPDATE journal_knowledge_entries SET deleted=1, entry='{}'
         WHERE host_id=? AND project_key=? AND entry_id=?`
      )
      .run(host, key, id)
    this.db
      .prepare(
        'DELETE FROM journal_knowledge_history WHERE host_id=? AND project_key=? AND entry_id=?'
      )
      .run(host, key, id)
    this.onScrubbed()
  }

  /** A repository that gains a remote gives its project a new id, and its rows go with it. A key
   *  that still names a live project keeps its own. */
  follow(project: KnowledgeProject): void {
    const { host, key, repoIds } = project
    for (const old of this.leftBehind(project)) {
      for (const table of ['journal_knowledge_entries', 'journal_knowledge_history']) {
        this.db
          .prepare(`UPDATE OR IGNORE ${table} SET project_key=? WHERE host_id=? AND project_key=?`)
          .run(key, host, old)
        this.db.prepare(`DELETE FROM ${table} WHERE host_id=? AND project_key=?`).run(host, old)
      }
      this.db
        .prepare('DELETE FROM journal_knowledge_projects WHERE host_id=? AND project_key=?')
        .run(host, old)
    }
    this.db
      .prepare(
        `INSERT INTO journal_knowledge_projects (host_id, project_key, repo_ids) VALUES (?, ?, ?)
         ON CONFLICT (host_id, project_key) DO UPDATE SET repo_ids=excluded.repo_ids`
      )
      .run(host, key, JSON.stringify(repoIds))
  }

  /** Whether rows of this project still stand under the id it had before. */
  isBehind(project: KnowledgeProject): boolean {
    return this.leftBehind(project).length > 0
  }

  private leftBehind({ host, key, repoIds, isLive }: KnowledgeProject): string[] {
    if (repoIds.length === 0) {
      return []
    }
    return this.db
      .prepare(
        'SELECT project_key, repo_ids FROM journal_knowledge_projects WHERE host_id=? AND project_key<>?'
      )
      .all(host, key)
      .flatMap((row) => {
        const known: unknown = JSON.parse(String(row.repo_ids))
        const old = String(row.project_key)
        return Array.isArray(known) && known.some((repo) => repoIds.includes(repo)) && !isLive(old)
          ? [old]
          : []
      })
  }
}
