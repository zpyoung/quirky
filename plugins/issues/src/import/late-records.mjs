import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openStore, transaction } from '../profile.mjs'
import { ImportRefusal, refusalAt } from './refusal.mjs'
import { checkRow } from './validation.mjs'

const prefixPattern = /^[A-Z][A-Z0-9]{1,5}$/

const exists = (db, table, column, value) =>
  !!db.prepare(`SELECT 1 FROM ${table} WHERE ${column}=?`).get(value)

const all = (db, table) =>
  db.prepare(`SELECT rowid AS ordinal, * FROM ${table} ORDER BY rowid`).all()

function insert(target, source, table, row, fallbacks = {}) {
  const columns = target.prepare('SELECT * FROM pragma_table_xinfo(?)').all(table)
  const record = Object.fromEntries(
    columns.map(({ name }) => [
      name,
      Object.hasOwn(row, name) ? row[name] : (fallbacks[name] ?? null)
    ])
  )
  try {
    checkRow(table, columns, record)
  } catch (error) {
    throw refusalAt(source, table, row.ordinal, error)
  }
  const names = columns.map(({ name }) => name)
  // Labels, links and relations may already be there; identities are checked by the caller.
  return target
    .prepare(`INSERT OR IGNORE INTO ${table} (${names}) VALUES (${names.map(() => '?')})`)
    .run(...Object.values(record)).changes
}

function movedKey(target, key) {
  return target.prepare('SELECT project_key FROM project_key_aliases WHERE old_key=?').get(key)
    ?.project_key
}

// Either side may have rekeyed a project since the import.
function liveProjectKey(source, target, key) {
  const moved = movedKey(target, key)
  if (moved || exists(target, 'projects', 'project_key', key)) {
    return moved ?? key
  }
  for (const { old_key } of source
    .prepare('SELECT old_key FROM project_key_aliases WHERE project_key=?')
    .all(key)) {
    const earlier = movedKey(target, old_key) ?? old_key
    if (exists(target, 'projects', 'project_key', earlier)) {
      return earlier
    }
  }
  return key
}

function ensureProject(source, target, table, record, key) {
  const sourceKey = record.project_key
  if (exists(target, 'projects', 'project_key', key)) {
    return
  }
  const row = source
    .prepare('SELECT rowid AS ordinal, * FROM projects WHERE project_key=?')
    .get(sourceKey)
  if (!row || !prefixPattern.test(row.prefix)) {
    const refusal = new ImportRefusal('Record in a project the old tracker does not describe')
    throw refusalAt(source, table, record.ordinal, refusal)
  }
  let prefix = row.prefix
  for (let suffix = 2; exists(target, 'projects', 'prefix', prefix); suffix++) {
    prefix = row.prefix.slice(0, 6 - String(suffix).length) + suffix
  }
  insert(target, source, 'projects', { ...row, project_key: key, prefix })
}

const prefixOf = (db, key) =>
  db.prepare('SELECT prefix FROM projects WHERE project_key=?').get(key)?.prefix

function numberTaken(target, table, marker, key, number) {
  return !!(
    target.prepare(`SELECT 1 FROM ${table} WHERE project_key=? AND number=?`).get(key, number) ||
    target
      .prepare('SELECT 1 FROM aliases WHERE project_key=? AND alias=? COLLATE NOCASE')
      .get(key, `${prefixOf(target, key)}-${marker}${number}`)
  )
}

/**
 * Files issues or decisions under their own numbers where those are still free. The rest take the
 * next number, after every record that can keep its own.
 */
function insertSubjects(source, target, rows, { table, marker, sequence, fallbacks }) {
  // two old projects can now be one, so their numbers can clash with each other too
  const claimed = new Set()
  const placed = rows.map((row) => {
    const key = liveProjectKey(source, target, row.project_key)
    ensureProject(source, target, table, row, key)
    const claim = JSON.stringify([key, row.number])
    const keeps = !claimed.has(claim) && !numberTaken(target, table, marker, key, row.number)
    claimed.add(claim)
    return { row, key, keeps }
  })
  const raise = target.prepare(
    `UPDATE projects SET ${sequence}=max(${sequence},?) WHERE project_key=?`
  )
  for (const { row, key, keeps } of placed) {
    if (keeps) {
      raise.run(row.number + 1, key)
    }
  }
  const renamed = []
  for (const { row, key, keeps } of placed) {
    const number = keeps
      ? row.number
      : target.prepare(`SELECT ${sequence} AS next FROM projects WHERE project_key=?`).get(key).next
    insert(target, source, table, { ...row, project_key: key, number }, fallbacks?.(row))
    raise.run(number + 1, key)
    const before = `${prefixOf(source, row.project_key)}-${marker}${row.number}`
    const after = `${prefixOf(target, key)}-${marker}${number}`
    if (before !== after) {
      renamed.push({ uid: row.uid, before, after })
    }
  }
  return renamed
}

// Its reference changed, so say so where the owner will look for the old one.
function noteRenames(target, renamed) {
  const note = target.prepare("INSERT INTO activity VALUES (?,?,?,?,'comment',?,NULL,NULL)")
  for (const { uid, before, after } of renamed) {
    note.run(
      randomUUID(),
      uid,
      Date.now(),
      JSON.stringify({ kind: 'human' }),
      `Filed as ${before} in the old tracker. It is ${after} here because that reference was not free.`
    )
  }
}

function copyLate(source, target) {
  const unseen = (table) =>
    all(source, table).filter((row) => !exists(target, table, 'uid', row.uid))
  const issues = unseen('issues')
  const decisions = unseen('decisions')
  const added = new Set([...issues, ...decisions].map((row) => row.uid))

  const renamed = insertSubjects(source, target, issues, {
    table: 'issues',
    marker: '',
    sequence: 'next_issue_seq',
    fallbacks: (row) => ({
      last_external_touch_at: row.last_touched_at,
      status_changed_at: row.created_at,
      automation_depth: 0
    })
  })
  renamed.push(
    ...insertSubjects(source, target, decisions, {
      table: 'decisions',
      marker: 'D',
      sequence: 'next_decision_seq'
    })
  )

  for (const row of decisions) {
    target
      .prepare(
        `UPDATE decisions AS d SET
          superseded_by_uid=(SELECT uid FROM decisions s WHERE s.uid=d.superseded_by_uid AND s.project_key=d.project_key),
          related_issue_uids_json=(SELECT json_group_array(j.value) FROM json_each(d.related_issue_uids_json) j
            JOIN issues i ON i.uid=j.value AND i.project_key=d.project_key)
        WHERE d.uid=?`
      )
      .run(row.uid)
  }

  for (const row of all(source, 'issue_labels').filter((entry) => added.has(entry.issue_uid))) {
    const { project_key } = target
      .prepare('SELECT project_key FROM issues WHERE uid=?')
      .get(row.issue_uid)
    const label = source
      .prepare(
        `SELECT l.rowid AS ordinal, l.* FROM labels l JOIN issues i USING(project_key)
        WHERE i.uid=? AND l.name_lower=?`
      )
      .get(row.issue_uid, row.name_lower)
    if (label) {
      insert(target, source, 'labels', { ...label, project_key })
      insert(target, source, 'issue_labels', row)
    }
  }
  for (const table of ['links', 'ledger_conversions']) {
    const column = table === 'links' ? 'issue_uid' : 'subject_uid'
    for (const row of all(source, table).filter((entry) => added.has(entry[column]))) {
      insert(target, source, table, row)
    }
  }
  // Only relations of new issues: an older pair may have been unrelated here since the import.
  const sameProject = target.prepare(
    'SELECT 1 FROM issues a JOIN issues b USING(project_key) WHERE a.uid=? AND b.uid=?'
  )
  for (const row of all(source, 'relations')) {
    if (
      (added.has(row.from_uid) || added.has(row.to_uid)) &&
      sameProject.get(row.from_uid, row.to_uid)
    ) {
      insert(target, source, 'relations', row)
    }
  }
  for (const row of all(source, 'aliases').filter((entry) => added.has(entry.subject_uid))) {
    const key = liveProjectKey(source, target, row.project_key)
    const display = /^[A-Z][A-Z0-9]{1,5}-D?\d+$/i.test(row.alias)
    const prefix = prefixOf(target, key)
    if (!display || !row.alias.toUpperCase().startsWith(`${prefix}-`)) {
      insert(target, source, 'aliases', { ...row, project_key: key })
    }
  }

  // Comments are only ever added. Other history of an older issue would contradict its state here.
  let history = 0
  for (const row of all(source, 'activity')) {
    const subject = added.has(row.subject_uid) || row.type === 'comment'
    if (
      subject &&
      !exists(target, 'activity', 'id', row.id) &&
      (exists(target, 'issues', 'uid', row.subject_uid) ||
        exists(target, 'decisions', 'uid', row.subject_uid))
    ) {
      history += insert(target, source, 'activity', row)
    }
  }
  noteRenames(target, renamed)

  const counts = { issues: issues.length, decisions: decisions.length, activity: history }
  if (Object.values(counts).some(Boolean)) {
    target.exec("UPDATE meta SET value=CAST(value AS INTEGER)+1 WHERE key='revision'")
  }
  return counts
}

/**
 * Brings over what an older Quirky wrote to the old tracker after the import, as after a downgrade.
 * Identities are random, so a record is copied once. Records already here are never overwritten,
 * and workflows and their runs stay behind.
 */
export function adoptLateRecords(profile, directory) {
  const path = join(profile, 'issues', 'issues.db')
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) {
    return null
  }
  const source = new DatabaseSync(path, { readOnly: true })
  try {
    source.exec('PRAGMA trusted_schema=OFF; BEGIN')
    const { user_version } = source.prepare('PRAGMA user_version').get()
    if (user_version !== 1 && user_version !== 2) {
      throw new Error('Unsupported schema version')
    }
    const target = openStore(directory)
    try {
      target.exec('PRAGMA busy_timeout=5000')
      return transaction(target, () => copyLate(source, target))
    } finally {
      target.close()
    }
  } finally {
    source.close()
  }
}
