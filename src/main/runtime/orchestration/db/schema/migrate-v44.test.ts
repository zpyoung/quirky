import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import Database, { type SqliteStatement } from '../../../../sqlite/sync-database'
import { selectOrchestrationPointerBatch } from '../../mailbox-pointer-eligibility'
import { SCHEMA_VERSION } from '../contract-constants'
import { OrchestrationDb } from '../orchestration-db'
import { dropDerivedDeliverySchema } from './derived-delivery-test-fixture'

const COORDINATOR_PANE = 'tab_coord:11111111-1111-4111-8111-111111111111'

function columnValues(rows: Record<string, unknown>[], column: string): unknown[] {
  return rows.map((row) => row[column])
}

function singleSql(statement: SqliteStatement): string {
  const sql = statement.get()?.sql
  if (typeof sql !== 'string') {
    throw new Error('expected one stored SQL statement')
  }
  return sql
}

/** Turns a current database back into the shape a v43 build left: no workstream column, old type CHECK. */
function downgradeToV43(raw: Database): void {
  dropDerivedDeliverySchema(raw)
  raw.exec('ALTER TABLE runs DROP COLUMN workstream_id')
  const tableSql = singleSql(
    raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
  )
  const indexes = columnValues(
    raw
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages' AND sql IS NOT NULL"
      )
      .all(),
    'sql'
  )
  raw.exec('DROP TRIGGER IF EXISTS trg_messages_route_coordinator_mail')
  raw.exec(`
    ${tableSql.replace('CREATE TABLE messages', 'CREATE TABLE messages_v43').replace(", 'workstream_signal'", '')};
    INSERT INTO messages_v43 SELECT * FROM messages;
    DROP TABLE messages;
    ALTER TABLE messages_v43 RENAME TO messages;
  `)
  for (const index of indexes) {
    if (typeof index !== 'string') {
      throw new Error('expected index SQL')
    }
    raw.exec(index)
  }
  raw.pragma('user_version = 43')
}

describe('orchestration schema v44', () => {
  const connections: OrchestrationDb[] = []
  const directories: string[] = []
  afterEach(() => {
    for (const db of connections.splice(0)) {
      db.close()
    }
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })
  function open(path: string): OrchestrationDb {
    const db = new OrchestrationDb(path)
    connections.push(db)
    return db
  }
  function databasePath(): string {
    const directory = mkdtempSync(join(tmpdir(), 'quirky-orchestration-v44-'))
    directories.push(directory)
    return join(directory, 'orchestration.db')
  }
  function seedV43Database(path: string): { runId: string; sequences: number[] } {
    const original = open(path)
    const run = original.createRun({
      objective: 'predates workstreams',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: COORDINATOR_PANE
    })
    const sequences = ['first', 'second', 'third'].map(
      (subject) =>
        original.insertMessage({ runId: run.id, from: 'worker', to: `run:${run.id}`, subject })
          .sequence
    )
    connections.pop()!.close()
    const raw = new Database(path)
    try {
      downgradeToV43(raw)
    } finally {
      raw.close()
    }
    return { runId: run.id, sequences }
  }
  function messagesSql(db: OrchestrationDb): string {
    return singleSql(
      db.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'messages'")
    )
  }

  it('adds a null workstream column to a v43 database and keeps its rows', () => {
    const path = databasePath()
    const { runId, sequences } = seedV43Database(path)

    const db = open(path)

    expect(db.db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    expect(db.hasColumn('runs', 'workstream_id')).toBe(true)
    expect(db.getRun(runId)?.workstream_id).toBeNull()
    expect(
      columnValues(
        db.db.prepare('SELECT sequence FROM messages ORDER BY sequence').all(),
        'sequence'
      )
    ).toEqual(sequences)
  })

  it('admits workstream_signal mail and keeps the messages indexes and sequence counter', () => {
    const path = databasePath()
    const { runId, sequences } = seedV43Database(path)

    const db = open(path)
    const signal = db.insertMessage({
      runId,
      from: 'supervisor',
      to: `run:${runId}`,
      subject: 'todo changed',
      type: 'workstream_signal'
    })

    expect(messagesSql(db)).toContain("'workstream_signal'")
    expect(signal.sequence).toBeGreaterThan(Math.max(...sequences))
    const indexes = columnValues(
      db.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages'")
        .all(),
      'name'
    )
    expect(indexes).toEqual(expect.arrayContaining(['idx_messages_id', 'idx_inbox', 'idx_thread']))
  })

  it('is idempotent when a v44 database is stamped back to v43 and reopened', () => {
    const path = databasePath()
    seedV43Database(path)
    open(path)
    connections.pop()!.close()
    const raw = new Database(path)
    raw.pragma('user_version = 43')
    raw.close()

    const db = open(path)

    expect(db.db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
    expect(db.hasColumn('runs', 'workstream_id')).toBe(true)
    expect(messagesSql(db).match(/'workstream_signal'/g)).toHaveLength(1)
  })

  it('creates the column and the message type on a fresh database', () => {
    const db = open(':memory:')

    expect(db.hasColumn('runs', 'workstream_id')).toBe(true)
    expect(messagesSql(db)).toContain("'workstream_signal'")
    expect(db.db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION)
  })

  it('stores the workstream id a Run is created with, and null otherwise', () => {
    const db = open(':memory:')
    const owned = db.createRun({
      objective: 'owned',
      coordinatorHandle: 'coord_a',
      coordinatorPaneKey: COORDINATOR_PANE,
      workstreamId: 'ws_1'
    })
    const plain = db.createRun({
      objective: 'plain',
      coordinatorHandle: 'coord_b',
      coordinatorPaneKey: 'tab_other:22222222-2222-4222-8222-222222222222'
    })

    expect(db.getRun(owned.id)?.workstream_id).toBe('ws_1')
    expect(db.getRun(plain.id)?.workstream_id).toBeNull()
  })

  it('offers a workstream_signal to the pointer like any other unread mail', () => {
    const db = open(':memory:')
    const mailbox = 'dispatch:d1'
    db.insertMessages([
      {
        runId: 'run_legacy_local',
        from: 'supervisor',
        to: mailbox,
        subject: 's',
        type: 'workstream_signal'
      }
    ])

    const batch = selectOrchestrationPointerBatch({
      db,
      mailboxHandle: mailbox,
      waiters: undefined,
      reservedTypes: undefined
    })

    expect(batch.messages.map((message) => message.type)).toEqual(['workstream_signal'])
  })
})
