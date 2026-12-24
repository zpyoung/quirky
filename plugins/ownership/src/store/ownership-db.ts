import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'

/** One entry per schema version. Append entries; never edit one that has shipped. */
const MIGRATIONS = [
  `
CREATE TABLE records (
  project_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  body TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, kind, id)
) STRICT;
CREATE TABLE evidence (
  project_key TEXT NOT NULL,
  member_key TEXT NOT NULL,
  commit_oid TEXT NOT NULL,
  path TEXT NOT NULL,
  digest TEXT,
  read_at INTEGER NOT NULL,
  PRIMARY KEY (project_key, member_key, commit_oid, path)
) STRICT;
`
]

const versionRow = z.object({ user_version: z.number() })
const bodyRow = z.object({ body: z.string() })
const evidenceRow = z.object({ path: z.string(), digest: z.string().nullable() })

export class OwnershipDb {
  readonly db: DatabaseSync
  readonly checkFence: () => void

  constructor(directory: string | null, checkFence: () => void = () => {}) {
    this.checkFence = checkFence
    if (directory !== null) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(directory === null ? ':memory:' : join(directory, 'ownership.db'))
    try {
      this.db.exec('PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL;')
      this.migrate()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  private version(): number {
    return versionRow.parse(this.db.prepare('PRAGMA user_version').get()).user_version
  }

  private migrate(): void {
    if (this.version() > MIGRATIONS.length) {
      throw new Error(`Unsupported ownership database schema v${this.version()}`)
    }
    if (this.version() === MIGRATIONS.length) {
      return
    }
    this.transaction(() => {
      for (let version = this.version(); version < MIGRATIONS.length; version += 1) {
        this.db.exec(`${MIGRATIONS[version]}; PRAGMA user_version = ${version + 1};`)
      }
    })
  }

  transaction<T>(work: () => T): T {
    this.checkFence()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.checkFence()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void {
    this.db.close()
  }

  evidence(
    projectKey: string,
    memberKey: string,
    commit: string,
    paths: readonly string[]
  ): Record<string, string | null> | null {
    const rows = z
      .array(evidenceRow)
      .parse(
        this.db
          .prepare(
            'SELECT path, digest FROM evidence WHERE project_key = ? AND member_key = ? AND commit_oid = ?'
          )
          .all(projectKey, memberKey, commit)
      )
    const files = Object.fromEntries(rows.map(({ path, digest }) => [path, digest]))
    return paths.every((path) => Object.hasOwn(files, path)) ? files : null
  }

  latestBaseline(projectKey: string, memberKey: string): string | null {
    const row = this.db
      .prepare(
        'SELECT commit_oid FROM evidence WHERE project_key = ? AND member_key = ? ORDER BY read_at DESC, rowid DESC LIMIT 1'
      )
      .get(projectKey, memberKey)
    return row ? z.object({ commit_oid: z.string() }).parse(row).commit_oid : null
  }

  saveEvidence(
    projectKey: string,
    memberKey: string,
    commit: string,
    files: Record<string, string | null>
  ): void {
    this.transaction(() => {
      this.db
        .prepare(
          'DELETE FROM evidence WHERE project_key = ? AND member_key = ? AND commit_oid NOT IN (SELECT commit_oid FROM evidence WHERE project_key = ? AND member_key = ? GROUP BY commit_oid ORDER BY max(read_at) DESC LIMIT 20)'
        )
        .run(projectKey, memberKey, projectKey, memberKey)
      const insert = this.db.prepare(
        'INSERT INTO evidence(project_key, member_key, commit_oid, path, digest, read_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET digest = excluded.digest, read_at = excluded.read_at'
      )
      const readAt = Date.now()
      for (const [path, digest] of Object.entries(files)) {
        insert.run(projectKey, memberKey, commit, path, digest, readAt)
      }
    })
  }

  /** What was read under a grant goes when the grant does. Decisions stay. */
  forgetEvidenceExcept(approved: readonly string[]): void {
    this.db
      .prepare('DELETE FROM evidence WHERE project_key NOT IN (SELECT value FROM json_each(?))')
      .run(JSON.stringify(approved))
  }

  deleteProject(projectKey: string): void {
    this.transaction(() => {
      for (const table of ['records', 'evidence']) {
        this.db.prepare(`DELETE FROM ${table} WHERE project_key = ?`).run(projectKey)
      }
    })
  }
}

/** One kind of JSON record in one project. A record this version can't read is an error, not a gap. */
export class RecordSet<Schema extends z.ZodType> {
  constructor(
    private readonly store: OwnershipDb,
    private readonly projectKey: string,
    private readonly kind: string,
    private readonly schema: Schema
  ) {}

  get(id: string): z.infer<Schema> | null {
    const row = this.store.db
      .prepare('SELECT body FROM records WHERE project_key = ? AND kind = ? AND id = ?')
      .get(this.projectKey, this.kind, id)
    return row ? this.read(row) : null
  }

  list(): z.infer<Schema>[] {
    return this.store.db
      .prepare('SELECT body FROM records WHERE project_key = ? AND kind = ? ORDER BY rowid')
      .all(this.projectKey, this.kind)
      .map((row) => this.read(row))
  }

  /** Parses only the records whose top-level `field` is `value`, so finished work costs little. */
  where(field: Extract<keyof z.infer<Schema>, string>, value: string): z.infer<Schema>[] {
    return this.store.db
      .prepare(
        'SELECT body FROM records WHERE project_key = ? AND kind = ? AND json_extract(body, ?) = ? ORDER BY rowid'
      )
      .all(this.projectKey, this.kind, `$.${field}`, value)
      .map((row) => this.read(row))
  }

  put(id: string, value: z.input<Schema>): z.infer<Schema> {
    const parsed = this.schema.parse(value)
    this.store.checkFence()
    this.store.db
      .prepare(
        'INSERT INTO records(project_key, kind, id, body, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at'
      )
      .run(this.projectKey, this.kind, id, JSON.stringify(parsed), Date.now())
    return parsed
  }

  delete(id: string): void {
    this.store.db
      .prepare('DELETE FROM records WHERE project_key = ? AND kind = ? AND id = ?')
      .run(this.projectKey, this.kind, id)
  }

  private read(row: unknown): z.infer<Schema> {
    return this.schema.parse(JSON.parse(bodyRow.parse(row).body))
  }
}
