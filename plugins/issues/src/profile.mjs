import { createHash } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  closeSync,
  fsyncSync,
  unlinkSync,
  lstatSync
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { domainSchema, hostWorkSchema, workflowSchema } from './schema.mjs'

export const version = 1

export function digest(value) {
  return createHash('sha256').update(value).digest('hex')
}

const holdSchema = `
    CREATE TABLE import_holds (
      category TEXT NOT NULL, identity TEXT NOT NULL, issue_uid TEXT NOT NULL,
      resolved_at INTEGER, resolved_by TEXT, outcome TEXT, reference TEXT,
      PRIMARY KEY(category,identity)
    ) STRICT;
    CREATE INDEX unresolved_imports ON import_holds(issue_uid) WHERE resolved_at IS NULL;
`

// An additive schema change for existing plugin stores. Only the inert,
// plugin-owned review records are needed to reconstruct outstanding holds.
export function populateHolds(db) {
  db.exec(`
    INSERT INTO import_holds(category,identity,issue_uid)
      SELECT 'run',id,issue_uid FROM workflow_runs WHERE state='review';
    INSERT INTO import_holds(category,identity,issue_uid)
      SELECT 'reservation',identity,identity FROM workflow_review w WHERE category='reservation' AND
        (json_extract(previous_json,'$.holder')='manual' OR NOT EXISTS (
          SELECT 1 FROM import_holds h WHERE h.category='run'
          AND h.identity=json_extract(w.previous_json,'$.ref') AND h.issue_uid=w.identity));
 `)
}

export function initialize(db) {
  db.exec(`${domainSchema}
    ${workflowSchema}
    CREATE TABLE setup (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      receipt TEXT NOT NULL
    ) STRICT;
    CREATE TABLE workflow_files (
      path TEXT PRIMARY KEY, content BLOB NOT NULL, conflict INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE workflow_review (
      category TEXT NOT NULL, identity TEXT NOT NULL, previous_json TEXT NOT NULL,
      PRIMARY KEY(category,identity)
    ) STRICT;
    ${holdSchema}
    ${hostWorkSchema}
    CREATE TABLE event_cursor (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1), processed INTEGER NOT NULL
    ) STRICT;
    INSERT INTO event_cursor VALUES (1, 0);
    PRAGMA user_version = ${version};
  `)
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } finally {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
  }
}

export async function withSetupLease(directory, work) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const stat = lstatSync(directory)
  if (!stat.isDirectory() || stat.mode & 0o077) {
    throw new Error('Private directory required')
  }
  const lock = new DatabaseSync(join(directory, 'setup.lock'))
  try {
    lock.exec('BEGIN IMMEDIATE')
    return await work()
  } finally {
    lock.close()
  }
}

function installOnce(db, table, install) {
  const installed = () =>
    db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)
  if (!installed()) {
    transaction(db, () => {
      if (!installed()) {
        install()
      }
    })
  }
}

const livePath = (directory) => join(directory, 'records.db')

export function openStore(directory, options = {}) {
  const path = livePath(directory)
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Owner setup required')
  }
  const db = new DatabaseSync(path, options)
  try {
    if (
      db.prepare('PRAGMA user_version').get().user_version !== version ||
      !db.prepare('SELECT 1 FROM setup WHERE singleton=1').get()
    ) {
      throw new Error('Unsupported store')
    }
    if (!options.readOnly) {
      installOnce(db, 'import_holds', () => {
        db.exec(holdSchema)
        populateHolds(db)
      })
      installOnce(db, 'agent_starts', () => db.exec(hostWorkSchema))
    }
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function receipt(directory) {
  if (!existsSync(livePath(directory))) {
    return null
  }
  const db = openStore(directory, { readOnly: true })
  try {
    return JSON.parse(db.prepare('SELECT receipt FROM setup').get().receipt)
  } finally {
    db.close()
  }
}

// Link a closed, rollback-journal database so an existing destination can never be replaced.
export function publish(directory, path) {
  linkSync(path, livePath(directory))
  const fd = openSync(directory, 'r')
  try {
    fsyncSync(fd)
    unlinkSync(path)
  } finally {
    closeSync(fd)
  }
}
