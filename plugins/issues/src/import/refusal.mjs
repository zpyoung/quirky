import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Why the old tracker was not imported, naming the record at fault when there is one. */
export class ImportRefusal extends Error {
  constructor(reason, record = {}) {
    super(reason)
    this.record = record
  }
}

// Keys and numbers only: a report must never repeat what the owner wrote.
function recordAt(db, table, rowid) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE rowid=?`).get(rowid)
  const record = { table, row: rowid }
  const id = row?.uid ?? row?.id
  if (typeof id === 'string' && /^[\w:.-]{1,64}$/.test(id)) {
    record.id = id
  }
  const uid = row?.uid ?? row?.issue_uid ?? row?.subject_uid ?? row?.from_uid
  if (uid !== undefined) {
    for (const [source, marker] of [
      ['issues', ''],
      ['decisions', 'D']
    ]) {
      const subject = db
        .prepare(
          `SELECT p.prefix, t.number FROM ${source} t JOIN projects p USING(project_key) WHERE t.uid=?`
        )
        .get(uid)
      if (/^[A-Z][A-Z0-9]{1,5}$/.test(subject?.prefix) && Number.isSafeInteger(subject.number)) {
        record.ref = `${subject.prefix}-${marker}${subject.number}`
      }
    }
  }
  return record
}

export function refusalAt(db, table, rowid, error) {
  const known = error instanceof ImportRefusal || typeof error.errcode === 'number'
  return new ImportRefusal(known ? error.message : 'Unreadable value', {
    ...error.record,
    ...recordAt(db, table, rowid)
  })
}

/** Safe to log and show: file system and parser messages can quote paths or stored text. */
export function describeFailure(error) {
  if (error instanceof ImportRefusal) {
    return { reason: error.message, ...error.record }
  }
  if (error instanceof SyntaxError) {
    return { reason: 'Unreadable value' }
  }
  return { reason: typeof error.code === 'string' && error.path ? error.code : error.message }
}

const failurePath = (directory) => join(directory, 'import-failure.json')

export function recordFailure(directory, error) {
  writeFileSync(
    failurePath(directory),
    JSON.stringify({ ...describeFailure(error), at: Date.now() }),
    { mode: 0o600 }
  )
}

export function clearFailure(directory) {
  rmSync(failurePath(directory), { force: true })
}

export function readFailure(directory) {
  try {
    return JSON.parse(readFileSync(failurePath(directory), 'utf8'))
  } catch {
    return null
  }
}
