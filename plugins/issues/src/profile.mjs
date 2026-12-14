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
import { domainSchema, workflowSchema } from './schema.mjs'

export const version = 1

export function digest(value) {
  return createHash('sha256').update(value).digest('hex')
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
