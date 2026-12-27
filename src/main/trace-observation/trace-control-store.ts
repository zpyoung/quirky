import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  TRACE_POLICY_VERSION,
  type TraceObservationScope,
  type TraceStoreFailure
} from '../../shared/trace-observation'
import { withReentrantImmediateTransaction } from '../fork-heimdall/transaction-scope'
import type Database from '../sqlite/sync-database'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import { discardDeletedBytes, openTraceDatabase } from './trace-database'

/** The event database on this host. It holds both the traces and the export queue. */
export const HOST_TRACE_STORE = 'quirky.host'

const TOMBSTONE_LIMIT = 200_000
const COMPLETED_DELETIONS_KEPT = 20

const SCHEMA = `
CREATE TABLE identity (name TEXT PRIMARY KEY, value BLOB NOT NULL);
CREATE TABLE scope (
  id INTEGER PRIMARY KEY,
  project TEXT NOT NULL,
  agent TEXT NOT NULL,
  policy_version INTEGER NOT NULL,
  settings TEXT NOT NULL,
  collection TEXT,
  erased_through INTEGER,
  UNIQUE (project, agent)
);
CREATE TABLE collection (
  id TEXT PRIMARY KEY,
  scope INTEGER NOT NULL,
  key BLOB,
  opened_at INTEGER NOT NULL,
  closed_at INTEGER
);
CREATE INDEX collection_scope ON collection (scope, opened_at);
CREATE TABLE exposure (collection TEXT NOT NULL, store TEXT NOT NULL, PRIMARY KEY (collection, store));
CREATE TABLE purge (
  seq INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  scope INTEGER NOT NULL,
  requested_at INTEGER NOT NULL,
  collections TEXT NOT NULL
);
CREATE TABLE purge_store (
  purge TEXT NOT NULL,
  store TEXT NOT NULL,
  acknowledged_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_failure TEXT,
  PRIMARY KEY (purge, store)
);
CREATE TABLE tombstone (seq INTEGER PRIMARY KEY, tag BLOB NOT NULL UNIQUE, scope INTEGER NOT NULL);
CREATE INDEX tombstone_scope ON tombstone (scope, seq);
`

const names = z.array(z.string())
const settingsSchema = z.object({
  workspaces: names.nullable(),
  branches: names.nullable(),
  holdouts: names,
  exportTo: names,
  limits: z.object({ maxAgeDays: z.number(), maxBytes: z.number() })
})
const failure = z.enum(['offline', 'timeout', 'failed'])

export type TraceScopeSettings = Pick<
  TraceObservationScope,
  'workspaces' | 'branches' | 'holdouts' | 'exportTo' | 'limits'
>

export type TraceScopeRecord = TraceScopeSettings & {
  id: number
  project: string
  agent: string
  policyVersion: number
  /** Null while collection is off. */
  collection: string | null
  erasedThrough: number | null
}

export type TraceCollectionRecord = { id: string; openedAt: number; closedAt: number | null }

/**
 * Runs on every open, so a v1 store made before this table existed gains it without
 * losing grants or collections; older builds simply never read it. A cleared control
 * stays as an inactive row: advice ignores it, but its revision still fences writers.
 */
const RETENTION_CONTROL_SCHEMA = `
CREATE TABLE IF NOT EXISTS retention_control (
  collection TEXT NOT NULL,
  session TEXT NOT NULL,
  branch TEXT NOT NULL,
  revision INTEGER NOT NULL,
  as_of INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  pinned TEXT NOT NULL,
  denied TEXT NOT NULL,
  PRIMARY KEY (collection, session)
);
`

/** One person's pin/deny attestation for a collection. `session` is '' for the whole
 *  collection, else the chat's fingerprinted handle; outputs are fingerprinted handles. */
export type TraceRetentionControlRecord = {
  collection: string
  session: string
  branch: string
  revision: number
  asOfMs: number
  /** False for a cleared tombstone: fenced writers still see its revision, advice does not. */
  active: boolean
  pinnedOutputs: string[]
  deniedOutputs: string[]
}

export type TracePurgeStoreRecord = {
  store: string
  acknowledgedAt: number | null
  attempts: number
  lastFailure: TraceStoreFailure | null
}

export type TracePurgeRecord = {
  id: string
  scope: number
  requestedAt: number
  collections: string[]
  stores: TracePurgeStoreRecord[]
}

const text = (row: SqliteRow, name: string): string => z.string().parse(row[name])
const integer = (row: SqliteRow, name: string): number => z.number().parse(row[name])
const nullableInteger = (row: SqliteRow, name: string): number | null =>
  z.number().nullable().parse(row[name])
const bytes = (value: unknown): Buffer => Buffer.from(z.instanceof(Uint8Array).parse(value))

const everyScope = (settings: TraceScopeSettings): string => {
  const { limits: _limits, ...scope } = settings
  return JSON.stringify(scope)
}

/** Grants, keys, the purge ledger and tombstones. Kept apart from the events, so erasing still
 *  records its intent when the event storage is offline. */
export class TraceControlStore {
  private readonly tombstoneKey: Buffer

  private constructor(private readonly db: Database) {
    const key = this.identity('tombstone_key')
    this.tombstoneKey = key ?? randomBytes(32)
    if (!key) {
      this.setIdentity('tombstone_key', this.tombstoneKey)
    }
  }

  /** A profile copied to another host keeps its history but not its consent. */
  static open(path: string, consentHost: string, now: number): TraceControlStore {
    const store = new TraceControlStore(
      openTraceDatabase(path, 1, SCHEMA, RETENTION_CONTROL_SCHEMA)
    )
    const host = createHash('sha256').update(consentHost).digest()
    store.transact(() => {
      if (!store.identity('host')?.equals(host)) {
        for (const scope of store.scopes()) {
          store.stop(scope.id, now)
        }
        store.setIdentity('host', host)
      }
    })
    return store
  }

  transact<T>(run: () => T): T {
    return withReentrantImmediateTransaction(this.db, run)
  }

  scopes(): TraceScopeRecord[] {
    return this.db
      .prepare(
        `SELECT id, project, agent, policy_version, settings, collection, erased_through
         FROM scope ORDER BY project, agent`
      )
      .all()
      .map((row) => ({
        id: integer(row, 'id'),
        project: text(row, 'project'),
        agent: text(row, 'agent'),
        policyVersion: integer(row, 'policy_version'),
        ...settingsSchema.parse(JSON.parse(text(row, 'settings'))),
        collection: z.string().nullable().parse(row.collection),
        erasedThrough: nullableInteger(row, 'erased_through')
      }))
  }

  scope(project: string, agent: string): TraceScopeRecord | null {
    return this.scopes().find((scope) => scope.project === project && scope.agent === agent) ?? null
  }

  enable(project: string, agent: string, settings: TraceScopeSettings, now: number): void {
    this.transact(() => {
      const current = this.scope(project, agent)
      this.db
        .prepare(
          `INSERT INTO scope (project, agent, policy_version, settings) VALUES (?, ?, ?, ?)
           ON CONFLICT (project, agent) DO UPDATE
           SET policy_version = excluded.policy_version, settings = excluded.settings`
        )
        .run(project, agent, TRACE_POLICY_VERSION, JSON.stringify(settings))
      const next = this.scope(project, agent)
      const unchanged =
        current?.collection &&
        current.policyVersion === TRACE_POLICY_VERSION &&
        everyScope(settingsSchema.parse(current)) === everyScope(settingsSchema.parse(settings))
      if (next && !unchanged) {
        this.stop(next.id, now)
        this.openCollection(next.id, now)
      }
    })
  }

  /** Discards the key too, so nothing can be matched to the closed collection's identifiers. */
  stop(scope: number, now: number): void {
    this.transact(() => {
      this.db.prepare('UPDATE scope SET collection = NULL WHERE id = ?').run(scope)
      this.db
        .prepare(
          'UPDATE collection SET key = NULL, closed_at = ? WHERE scope = ? AND closed_at IS NULL'
        )
        .run(now, scope)
    })
  }

  /** Records what must be deleted, and cuts off access to it, before any store is asked to. */
  erase(scope: TraceScopeRecord, now: number): void {
    this.transact(() => {
      const collections = this.collections(scope.id).map(({ id }) => id)
      const purge = randomUUID()
      this.db
        .prepare('INSERT INTO purge (id, scope, requested_at, collections) VALUES (?, ?, ?, ?)')
        .run(purge, scope.id, now, JSON.stringify(collections))
      for (const store of new Set([
        HOST_TRACE_STORE,
        ...collections.flatMap((id) => this.exposedTo(id))
      ])) {
        this.db.prepare('INSERT INTO purge_store (purge, store) VALUES (?, ?)').run(purge, store)
      }
      this.stop(scope.id, now)
      this.forget(collections)
      this.db
        .prepare(
          'UPDATE scope SET erased_through = max(coalesce(erased_through, 0), ?) WHERE id = ?'
        )
        .run(now, scope.id)
      if (scope.collection) {
        this.openCollection(scope.id, now)
      }
    })
  }

  /** Newest first. Erased collections are not listed. */
  collections(scope: number): TraceCollectionRecord[] {
    return this.db
      .prepare(
        `SELECT id, opened_at, closed_at FROM collection WHERE scope = ?
         ORDER BY opened_at DESC, rowid DESC`
      )
      .all(scope)
      .map((row) => ({
        id: text(row, 'id'),
        openedAt: integer(row, 'opened_at'),
        closedAt: nullableInteger(row, 'closed_at')
      }))
  }

  /** Null once the collection is closed. */
  collectionKey(id: string): Buffer | null {
    const row = this.db.prepare('SELECT key FROM collection WHERE id = ?').get(id)
    return row?.key ? bytes(row.key) : null
  }

  forget(collections: readonly string[]): void {
    this.transact(() => {
      for (const id of collections) {
        this.db.prepare('DELETE FROM collection WHERE id = ?').run(id)
        this.db.prepare('DELETE FROM exposure WHERE collection = ?').run(id)
        this.db.prepare('DELETE FROM retention_control WHERE collection = ?').run(id)
      }
    })
  }

  /** The attestation for one collection and chat handle ('' for the whole collection), or null. */
  retentionControl(collection: string, session: string): TraceRetentionControlRecord | null {
    const row = this.db
      .prepare(
        `SELECT branch, revision, as_of, active, pinned, denied FROM retention_control
         WHERE collection = ? AND session = ?`
      )
      .get(collection, session)
    return row
      ? {
          collection,
          session,
          branch: text(row, 'branch'),
          revision: integer(row, 'revision'),
          asOfMs: integer(row, 'as_of'),
          active: integer(row, 'active') === 1,
          pinnedOutputs: names.parse(JSON.parse(text(row, 'pinned'))),
          deniedOutputs: names.parse(JSON.parse(text(row, 'denied')))
        }
      : null
  }

  /** Records an attestation only at the revision the caller saw; null when it moved since. */
  setRetentionControl(control: {
    collection: string
    session: string
    branch: string
    asOfMs: number
    pinnedOutputs: string[]
    deniedOutputs: string[]
    expectedRevision: number
  }): TraceRetentionControlRecord | null {
    return this.transact(() => {
      const current = this.retentionControl(control.collection, control.session)
      if ((current?.revision ?? 0) !== control.expectedRevision) {
        return null
      }
      const revision = control.expectedRevision + 1
      this.db
        .prepare(
          `INSERT INTO retention_control (collection, session, branch, revision, as_of, active, pinned, denied)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (collection, session) DO UPDATE SET
             branch = excluded.branch, revision = excluded.revision, as_of = excluded.as_of,
             active = 1, pinned = excluded.pinned, denied = excluded.denied`
        )
        .run(
          control.collection,
          control.session,
          control.branch,
          revision,
          control.asOfMs,
          1,
          JSON.stringify(control.pinnedOutputs),
          JSON.stringify(control.deniedOutputs)
        )
      return {
        collection: control.collection,
        session: control.session,
        branch: control.branch,
        asOfMs: control.asOfMs,
        active: true,
        pinnedOutputs: control.pinnedOutputs,
        deniedOutputs: control.deniedOutputs,
        revision
      }
    })
  }

  /**
   * Withdraws an attestation behind the same revision fence as a write: the row stays
   * as an inactive tombstone at the next revision, so a stale writer cannot revive the
   * pre-clear sets and revision 0 never becomes writable again. Null on conflict.
   */
  clearRetentionControl(control: {
    collection: string
    session: string
    asOfMs: number
    expectedRevision: number
  }): TraceRetentionControlRecord | null {
    return this.transact(() => {
      const current = this.retentionControl(control.collection, control.session)
      if ((current?.revision ?? 0) !== control.expectedRevision) {
        return null
      }
      const revision = control.expectedRevision + 1
      const branch = current?.branch ?? ''
      this.db
        .prepare(
          `INSERT INTO retention_control (collection, session, branch, revision, as_of, active, pinned, denied)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?)
           ON CONFLICT (collection, session) DO UPDATE SET
             revision = excluded.revision, as_of = excluded.as_of, active = 0,
             pinned = excluded.pinned, denied = excluded.denied`
        )
        .run(
          control.collection,
          control.session,
          branch,
          revision,
          control.asOfMs,
          JSON.stringify([]),
          JSON.stringify([])
        )
      return {
        collection: control.collection,
        session: control.session,
        branch,
        asOfMs: control.asOfMs,
        active: false,
        pinnedOutputs: [],
        deniedOutputs: [],
        revision
      }
    })
  }

  /** Call before a store receives anything, so a crash can't leave a copy that no purge names. */
  expose(collection: string, store: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO exposure (collection, store) VALUES (?, ?)')
      .run(collection, store)
  }

  /** Once the store says that it has nothing of the collection, no later purge waits for it. */
  withdraw(collection: string, store: string): void {
    this.db
      .prepare('DELETE FROM exposure WHERE collection = ? AND store = ?')
      .run(collection, store)
  }

  exposedTo(collection: string): string[] {
    return this.db
      .prepare('SELECT store FROM exposure WHERE collection = ? ORDER BY store')
      .all(collection)
      .map((row) => text(row, 'store'))
  }

  /** Oldest first. */
  purges(scope?: number): TracePurgeRecord[] {
    const rows =
      scope === undefined
        ? this.db
            .prepare('SELECT id, scope, requested_at, collections FROM purge ORDER BY seq')
            .all()
        : this.db
            .prepare(
              'SELECT id, scope, requested_at, collections FROM purge WHERE scope = ? ORDER BY seq'
            )
            .all(scope)
    return rows.map((row) => ({
      id: text(row, 'id'),
      scope: integer(row, 'scope'),
      requestedAt: integer(row, 'requested_at'),
      collections: names.parse(JSON.parse(text(row, 'collections'))),
      stores: this.db
        .prepare(
          `SELECT store, acknowledged_at, attempts, last_failure FROM purge_store
           WHERE purge = ? ORDER BY store`
        )
        .all(text(row, 'id'))
        .map((target) => ({
          store: text(target, 'store'),
          acknowledgedAt: nullableInteger(target, 'acknowledged_at'),
          attempts: integer(target, 'attempts'),
          lastFailure: failure.nullable().parse(target.last_failure)
        }))
    }))
  }

  pendingPurges(store: string): TracePurgeRecord[] {
    return this.purges().filter((purge) =>
      purge.stores.some((target) => target.store === store && target.acknowledgedAt === null)
    )
  }

  notePurgeAttempt(purge: string, store: string): void {
    this.db
      .prepare('UPDATE purge_store SET attempts = attempts + 1 WHERE purge = ? AND store = ?')
      .run(purge, store)
  }

  notePurgeFailure(purge: string, store: string, reason: TraceStoreFailure): void {
    this.db
      .prepare('UPDATE purge_store SET last_failure = ? WHERE purge = ? AND store = ?')
      .run(reason, purge, store)
  }

  acknowledgePurge(purge: string, store: string, now: number): void {
    this.transact(() => {
      this.db
        .prepare(
          `UPDATE purge_store SET acknowledged_at = ?, last_failure = NULL
           WHERE purge = ? AND store = ? AND acknowledged_at IS NULL`
        )
        .run(now, purge, store)
      this.db
        .prepare(
          `DELETE FROM purge WHERE id IN (
             SELECT done.id FROM purge AS done
             WHERE done.scope = (SELECT scope FROM purge WHERE id = ?) AND NOT EXISTS (
               SELECT 1 FROM purge_store WHERE purge = done.id AND acknowledged_at IS NULL
             )
             ORDER BY done.seq DESC LIMIT -1 OFFSET ?
           )`
        )
        .run(purge, COMPLETED_DELETIONS_KEPT)
      this.db.exec('DELETE FROM purge_store WHERE purge NOT IN (SELECT id FROM purge)')
    })
  }

  /** Names this Observe to a store that others share, and says nothing else about it. */
  observer(): string {
    return createHmac('sha256', this.tombstoneKey).update('observer').digest('hex').slice(0, 32)
  }

  /** Names one event across collections. Kept on this host only, never in an event or export. */
  tombstoneTag(project: string, eventId: string): Buffer {
    return createHmac('sha256', this.tombstoneKey)
      .update(JSON.stringify([project, eventId]))
      .digest()
      .subarray(0, 16)
  }

  isTombstoned(tag: Buffer): boolean {
    return this.db.prepare('SELECT 1 AS found FROM tombstone WHERE tag = ?').get(tag) !== undefined
  }

  bury(scope: number, tags: readonly Buffer[]): void {
    this.transact(() => {
      const insert = this.db.prepare('INSERT OR IGNORE INTO tombstone (tag, scope) VALUES (?, ?)')
      for (const tag of tags) {
        insert.run(tag, scope)
      }
      // The closed collection and the erase time still refuse what falls off here.
      this.db
        .prepare(
          `DELETE FROM tombstone WHERE scope = ?1 AND seq <= (
             SELECT seq FROM tombstone WHERE scope = ?1 ORDER BY seq DESC LIMIT 1 OFFSET ?2
           )`
        )
        .run(scope, TOMBSTONE_LIMIT)
    })
  }

  discardDeletedKeys(): void {
    discardDeletedBytes(this.db)
  }

  close(): void {
    this.db.close()
  }

  private openCollection(scope: number, now: number): void {
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO collection (id, scope, key, opened_at) VALUES (?, ?, ?, ?)')
      .run(id, scope, randomBytes(32), now)
    this.db.prepare('UPDATE scope SET collection = ? WHERE id = ?').run(id, scope)
  }

  private identity(name: string): Buffer | null {
    const row = this.db.prepare('SELECT value FROM identity WHERE name = ?').get(name)
    return row ? bytes(row.value) : null
  }

  private setIdentity(name: string, value: Buffer): void {
    this.db
      .prepare(
        `INSERT INTO identity (name, value) VALUES (?, ?)
         ON CONFLICT (name) DO UPDATE SET value = excluded.value`
      )
      .run(name, value)
  }
}
