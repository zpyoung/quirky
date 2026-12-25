import { existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CURRENT_SQLITE_SCHEMA_VERSION } from '@earendil-works/pi-durable/storage/sqlite'
import { WORKER_VERSION } from './worker-version.mjs'

const OWNER_VARIABLE = 'QUIRKY_PI_DURABLE_OWNER'
/** Raised when a release saves something the one before it would misread. */
const SESSION_FORMAT = 1
/** The agent's id names its plugin too. */
const IDENTITY = ['host', 'profile', 'agent', 'session', 'conversation']
const BLOCKED_TASKS_SHOWN = 3

/** This process may not open the session, and has written nothing to it. */
export class SessionRefusedError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SessionRefusedError'
  }
}

/** A newer owner has claimed the session, so nothing this process still wants to write counts. */
export class StaleOwnerError extends Error {
  constructor() {
    super('A newer worker owns this durable session, so this one can no longer write to it')
    this.name = 'StaleOwnerError'
  }
}

/** Who opens the session, as the host said it; null for a host from before it did. */
export function readOwnerClaim(env = process.env) {
  const text = env[OWNER_VARIABLE]
  if (text === undefined) {
    return null
  }
  const { fence, identity, host } = JSON.parse(text)
  if (!Number.isSafeInteger(fence) || fence < 0 || typeof identity !== 'object') {
    throw new SessionRefusedError('The host named this session in a way this worker cannot read')
  }
  return {
    fence,
    host,
    identity: Object.fromEntries(IDENTITY.map((key) => [key, identity[key] ?? null]))
  }
}

const refusal = (why) => new SessionRefusedError(`${why} Nothing in it was changed.`)

function checkOwner(saved, claim, isDrill) {
  if (!saved) {
    return
  }
  if (saved.format > SESSION_FORMAT) {
    throw refusal(
      `This chat was saved by version ${saved.worker} of the Pi Durable plugin, and version ${WORKER_VERSION} cannot read it. Update the plugin to go on.`
    )
  }
  if (!claim) {
    if (saved.identity !== null && !isDrill) {
      throw refusal('This chat was saved by a newer version of Quirky. Update Quirky to go on.')
    }
    return
  }
  const identity = JSON.parse(saved.identity ?? 'null')
  if (identity && IDENTITY.some((key) => (identity[key] ?? null) !== claim.identity[key])) {
    throw refusal('This saved session belongs to another chat, profile or computer.')
  }
  if (claim.fence < saved.fence) {
    throw refusal('A newer owner has opened this chat, so this worker may not.')
  }
}

function checkTasks(database, taskVersion) {
  const blocked = database
    .prepare("SELECT kind, record FROM tasks WHERE status != 'terminal' ORDER BY id")
    .all()
    .filter(({ kind, record }) => {
      const known = taskVersion(kind)
      return known === undefined || known < JSON.parse(record).version
    })
  if (blocked.length > 0) {
    const kinds = [...new Set(blocked.map(({ kind }) => kind))].slice(0, BLOCKED_TASKS_SHOWN)
    throw refusal(
      `This chat has saved work that version ${WORKER_VERSION} of the Pi Durable plugin cannot run (${kinds.join(', ')}). Update the plugin to go on.`
    )
  }
}

/**
 * A crash while SQLite made the file leaves a transaction beside it that never finished, and only a
 * connection that may write can undo it. A finished file uses a WAL and never has one.
 */
function undoUnfinishedCreation(path) {
  if (existsSync(`${path}-journal`)) {
    const database = new DatabaseSync(path)
    try {
      database.prepare('SELECT 1 FROM sqlite_master').get()
    } finally {
      database.close()
    }
  }
}

/**
 * Everything that can rule this process out, read without writing. Call it under the owner lease,
 * before the library opens the file: opening it already marks interrupted work as restarted.
 */
export function checkSavedSession(directory, { claim, isDrill = false, taskVersion }) {
  const path = join(directory, 'session.sqlite')
  if (!existsSync(path)) {
    return
  }
  undoUnfinishedCreation(path)
  const database = new DatabaseSync(path, { readOnly: true })
  try {
    const has = (table) =>
      database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
    if (has('quirky_owner')) {
      checkOwner(database.prepare('SELECT * FROM quirky_owner').get(), claim, isDrill)
    }
    if (!has('durable_schema')) {
      return
    }
    const { version } = database.prepare('SELECT version FROM durable_schema').get()
    if (version > CURRENT_SQLITE_SCHEMA_VERSION) {
      throw refusal(
        `This chat was saved in a newer format (${version}) than version ${WORKER_VERSION} of the Pi Durable plugin can read (${CURRENT_SQLITE_SCHEMA_VERSION}). Update the plugin to go on.`
      )
    }
    if (version === 0) {
      return
    }
    if (taskVersion) {
      checkTasks(database, taskVersion)
    }
    if (version < CURRENT_SQLITE_SCHEMA_VERSION) {
      // The upgrade rewrites the file, so what the older version could read is kept beside it.
      const copy = join(directory, `session.schema-${version}.sqlite`)
      rmSync(copy, { force: true })
      database.prepare('VACUUM INTO ?').run(copy)
    }
  } finally {
    database.close()
  }
}

const CREATE_OWNER = `CREATE TABLE IF NOT EXISTS quirky_owner (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  format INTEGER NOT NULL,
  identity TEXT,
  fence INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  worker TEXT NOT NULL
) STRICT`

/**
 * Takes the next generation of the session, and makes every later transaction prove it still holds
 * it. The check is inside the transaction it protects, so a late worker cannot commit even where
 * the operating system's lock was lost.
 */
export async function claimSession(database, claim) {
  const generation = await database.transaction(async (tx) => {
    await tx.exec(CREATE_OWNER)
    const saved = await tx.get('SELECT generation, fence, identity FROM quirky_owner')
    const next = (saved?.generation ?? 0) + 1
    await tx.run(
      'INSERT OR REPLACE INTO quirky_owner (singleton, format, identity, fence, generation, worker) VALUES (1, ?, ?, ?, ?, ?)',
      SESSION_FORMAT,
      claim ? JSON.stringify(claim.identity) : (saved?.identity ?? null),
      claim?.fence ?? saved?.fence ?? 0,
      next,
      WORKER_VERSION
    )
    return next
  })
  const transaction = database.transaction.bind(database)
  database.transaction = (run) =>
    transaction(async (tx) => {
      const owner = await tx.get('SELECT generation FROM quirky_owner')
      if (owner?.generation !== generation) {
        throw new StaleOwnerError()
      }
      return run(tx)
    })
  return generation
}
