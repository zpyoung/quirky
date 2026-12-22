import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { digest } from '../profile.mjs'
import { canonicalJson, planContent } from '../workflows/plan-content.mjs'
import { domainSchema, workflowSchema } from '../schema.mjs'
import { ImportRefusal, refusalAt } from './refusal.mjs'

const kinds = ['bug', 'task', 'test_gap', 'idea']
const statuses = ['triage', 'backlog', 'todo', 'in_progress', 'done', 'canceled']
const priorities = ['urgent', 'high', 'medium', 'low', 'none']
const filters = {
  kind: kinds,
  status: statuses,
  priority: priorities,
  label: null,
  filedBy: ['human', 'agent']
}

function validFilter(filter) {
  if (!filter || typeof filter !== 'object' || Array.isArray(filter)) {
    return false
  }
  return Object.entries(filter).every(([key, value]) => {
    if (key === 'readyOnly') {
      return typeof value === 'boolean'
    }
    if (key === 'text' || key === 'worktreeId') {
      return typeof value === 'string'
    }
    return (
      Object.hasOwn(filters, key) &&
      Array.isArray(value) &&
      value.every(
        (item) => typeof item === 'string' && (!filters[key] || filters[key].includes(item))
      )
    )
  })
}

// Setup also runs in an unpacked profile without the worker or its dependencies.
// Validate all fields that the reader needs even if the external target is offline.
function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalText(value, keys) {
  return keys.every((key) => value[key] === undefined || typeof value[key] === 'string')
}

function validSession(value) {
  return (
    record(value) &&
    optionalText(value, ['terminalHandle', 'paneKey', 'agentSessionId', 'worktreeId'])
  )
}

function validActor(value) {
  if (value?.kind === 'human') {
    return true
  }
  if (!record(value) || !optionalText(value, ['worktreeId', 'branch', 'commit'])) {
    return false
  }
  return (
    value.kind === 'unknown-agent' ||
    (value.kind === 'agent' &&
      typeof value.tool === 'string' &&
      (value.model === null || typeof value.model === 'string') &&
      validSession(value.session))
  )
}

function validWork(value) {
  switch (value?.kind) {
    case 'worktree':
      return (
        typeof value.worktreeId === 'string' &&
        value.worktreeId.length > 0 &&
        typeof value.name === 'string' &&
        optionalText(value, ['branch'])
      )
    case 'session':
      return validSession(value.session) && typeof value.label === 'string'
    case 'pr':
      return (
        value.provider === 'github' &&
        Number.isSafeInteger(value.number) &&
        value.number > 0 &&
        typeof value.url === 'string' &&
        value.url.length > 0 &&
        typeof value.title === 'string' &&
        ['open', 'closed', 'merged', 'draft'].includes(value.state) &&
        (value.checks === undefined ||
          ['success', 'failure', 'pending', 'none'].includes(value.checks)) &&
        ['started', 'branch', 'title', 'body'].includes(value.via)
      )
    default:
      return false
  }
}

function validJson(key, raw) {
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    // Built-in parse diagnostics can include a fragment of private source text.
    return false
  }
  switch (key) {
    case 'source_repo_ids_json':
    case 'related_issue_uids_json':
      return Array.isArray(value) && value.every((id) => typeof id === 'string' && id.length > 0)
    case 'filter_json':
      return validFilter(value)
    case 'filed_by_json':
    case 'worked_by_json':
    case 'actor_json':
    case 'author_json':
    case 'started_by_json':
    case 'approved_by_json':
      return validActor(value)
    case 'from_json':
    case 'to_json':
    case 'data_json':
      return record(value)
    case 'location_json':
      return (
        typeof value?.path === 'string' &&
        (value.line === undefined || Number.isSafeInteger(value.line))
      )
    case 'work_json':
      return validWork(value)
    default:
      return true
  }
}

export function checkRow(table, columns, row) {
  for (const { name, type, pk, notnull } of columns) {
    const value = row[name]
    if (value === null && !pk && !notnull) {
      continue
    }
    if (
      type === 'INTEGER'
        ? !Number.isSafeInteger(value)
        : typeof value !== 'string' || value.includes('\0')
    ) {
      throw new ImportRefusal(`Invalid field in ${table}`, { field: name })
    }
    if (pk && value === '') {
      throw new ImportRefusal('Empty identity', { field: name })
    }
    if (
      (name.endsWith('_at') || name === 'at' || name === 'wait_until') &&
      (value < 0 || value > 8640000000000000)
    ) {
      throw new ImportRefusal('Invalid timestamp', { field: name })
    }
    if (name.endsWith('_json') && !validJson(name, value)) {
      throw new ImportRefusal(`Invalid JSON field in ${table}`, { field: name })
    }
  }
  if (
    table === 'projects' &&
    (!/^[A-Z][A-Z0-9]{1,5}$/.test(row.prefix) ||
      row.prefix === 'BUG' ||
      !/^(project|folder):.+/.test(row.project_key) ||
      row.next_issue_seq < 1 ||
      row.next_decision_seq < 1)
  ) {
    throw new ImportRefusal('Invalid project')
  }
  if (
    (table === 'issues' || table === 'decisions') &&
    (row.number < 1 || row.number >= Number.MAX_SAFE_INTEGER || row.revision < 1)
  ) {
    throw new ImportRefusal('Invalid subject')
  }
  if (
    table === 'issues' &&
    (!kinds.includes(row.kind) ||
      !statuses.includes(row.status) ||
      !priorities.includes(row.priority) ||
      (row.cancel_reason !== null &&
        !['wont_do', 'duplicate', 'already_fixed', 'cannot_reproduce'].includes(row.cancel_reason)))
  ) {
    throw new ImportRefusal('Invalid issue')
  }
  if (
    table === 'decisions' &&
    !['proposed', 'accepted', 'rejected', 'superseded'].includes(row.status)
  ) {
    throw new ImportRefusal('Invalid decision')
  }
  if (
    table === 'labels' &&
    !['gray', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple'].includes(row.color)
  ) {
    throw new ImportRefusal('Invalid label color')
  }
  if (table === 'workflow_revisions' && (row.rev < 1 || digest(row.yaml) !== row.content_hash)) {
    throw new ImportRefusal('Invalid workflow revision')
  }
  if (table === 'workflow_pipeline_snapshots') {
    const definition = JSON.parse(row.definition_json)
    if (
      row.rev < 1 ||
      definition?.id !== row.pipeline_id ||
      !Array.isArray(definition.stages) ||
      digest(canonicalJson(definition)) !== row.content_hash
    ) {
      throw new ImportRefusal('Invalid workflow pipeline snapshot')
    }
  }
  if (table === 'relations' && !['blocks', 'related', 'duplicate_of'].includes(row.kind)) {
    throw new ImportRefusal('Invalid relation')
  }
}

function listTables(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all()
    .map((row) => row.name)
}

function layout(db, table) {
  return db.prepare('SELECT * FROM pragma_table_xinfo(?)').all(table)
}

export function inspectSchema(db) {
  if (
    db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view') OR sql LIKE 'CREATE VIRTUAL%'"
      )
      .get() ||
    db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok'
  ) {
    throw new Error('Unsafe or corrupt database')
  }
  const expected = new DatabaseSync(':memory:')
  try {
    expected.exec(domainSchema + workflowSchema)
    const tables = listTables(expected)
    if (JSON.stringify(tables) !== JSON.stringify(listTables(db))) {
      throw new Error('Unexpected source tables')
    }
    for (const table of tables) {
      if (JSON.stringify(layout(expected, table)) !== JSON.stringify(layout(db, table))) {
        throw new Error(`Unexpected columns in ${table}`)
      }
    }
    // Schema creation order places all project and subject identities before the dependent edges.
    return expected
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name <> 'sqlite_sequence' ORDER BY rowid"
      )
      .all()
      .map((row) => row.name)
  } finally {
    expected.close()
  }
}

const byIssue = (uid) => `(SELECT project_key FROM issues WHERE uid=t.${uid})`
const bySubject = `coalesce(${byIssue('subject_uid')}, (SELECT project_key FROM decisions WHERE uid=t.subject_uid))`
const byRun = '(SELECT project_key FROM workflow_runs WHERE id=t.run_id)'
const partitions = {
  meta: "''",
  issue_labels: byIssue('issue_uid'),
  relations: byIssue('from_uid'),
  links: byIssue('issue_uid'),
  activity: bySubject,
  ledger_conversions: bySubject,
  workflow_revisions: '(SELECT project_key FROM workflows WHERE uid=t.workflow_uid)',
  workflow_run_holds: byRun,
  workflow_offers: byRun,
  issue_work_reservations: byIssue('issue_uid'),
  workflow_steps: byRun,
  workflow_step_attempts: byRun,
  workflow_branch_guards: byRun,
  workflow_time_crossings: byIssue('issue_uid'),
  workflow_pipeline_snapshots: "''"
}

export function reconcile(db, tables, validate) {
  const checksums = {}
  const counts = {}
  for (const table of tables) {
    const columns = layout(db, table)
    const groups = new Map()
    const scope = partitions[table] ?? 't.project_key'
    const query = db.prepare(
      `SELECT ${scope} AS scope, t.rowid AS ordinal, t.* FROM ${table} t ORDER BY t.rowid`
    )
    counts[table] = 0
    for (const row of query.iterate()) {
      if (row.scope === null) {
        throw refusalAt(db, table, row.ordinal, new ImportRefusal(`Orphan in ${table}`))
      }
      if (validate) {
        try {
          checkRow(table, columns, row)
        } catch (error) {
          throw refusalAt(db, table, row.ordinal, error)
        }
      }
      const key = row.scope
      let group = groups.get(key)
      if (!group) {
        group = { count: 0, hash: createHash('sha256') }
        groups.set(key, group)
      }
      group.hash.update(`${JSON.stringify(Object.values(row))}\n`)
      group.count++
      counts[table]++
    }
    checksums[table] = Array.from(groups, ([key, group]) => [
      key,
      group.count,
      group.hash.digest('hex')
    ])
  }
  return { counts, checksums }
}

// Each query selects the rowid of one offending record in the named table.
const brokenReferences = [
  [
    'projects',
    'Project key is also an alias',
    'SELECT projects.rowid AS broken FROM projects JOIN project_key_aliases ON old_key=projects.project_key'
  ],
  [
    'issues',
    'Identity shared with a decision',
    'SELECT issues.rowid AS broken FROM issues JOIN decisions USING(uid)'
  ],
  [
    'aliases',
    'Alias names two records',
    'SELECT min(rowid) AS broken FROM aliases GROUP BY project_key,alias COLLATE NOCASE HAVING count(distinct subject_uid)>1'
  ],
  [
    'aliases',
    'Alias collides or points nowhere',
    `SELECT a.rowid AS broken FROM aliases a LEFT JOIN subjects s ON a.subject_uid=s.uid AND a.project_key=s.project_key
    WHERE s.uid IS NULL OR EXISTS (SELECT 1 FROM subjects b WHERE b.project_key=a.project_key AND b.ref=a.alias COLLATE NOCASE AND b.uid<>s.uid)`
  ],
  [
    'decisions',
    'Superseding decision not found',
    'SELECT d.rowid AS broken FROM decisions d LEFT JOIN decisions s ON s.uid=d.superseded_by_uid AND s.project_key=d.project_key WHERE d.superseded_by_uid IS NOT NULL AND (s.uid IS NULL OR s.uid=d.uid)'
  ],
  [
    'decisions',
    'Related issue not found',
    'SELECT d.rowid AS broken FROM decisions d,json_each(d.related_issue_uids_json) j LEFT JOIN issues i ON i.uid=j.value AND i.project_key=d.project_key WHERE i.uid IS NULL'
  ],
  [
    'issue_labels',
    'Label not found',
    'SELECT a.rowid AS broken FROM issue_labels a JOIN issues i ON i.uid=a.issue_uid LEFT JOIN labels l USING(project_key,name_lower) WHERE l.name IS NULL'
  ],
  [
    'relations',
    'Related issue not found',
    'SELECT r.rowid AS broken FROM relations r JOIN issues i ON i.uid=r.from_uid LEFT JOIN issues j ON j.uid=r.to_uid AND j.project_key=i.project_key WHERE j.uid IS NULL OR i.uid=j.uid'
  ],
  [
    'workflows',
    'Live workflow revision not found',
    'SELECT w.rowid AS broken FROM workflows w LEFT JOIN workflow_revisions v ON v.workflow_uid=w.uid AND v.rev=w.live_rev WHERE w.live_rev IS NOT NULL AND v.rev IS NULL'
  ],
  [
    'workflow_runs',
    'Run has no issue or workflow revision',
    `SELECT r.rowid AS broken FROM workflow_runs r LEFT JOIN workflows w ON w.uid=r.workflow_uid AND w.project_key=r.project_key
    LEFT JOIN workflow_revisions v ON v.workflow_uid=w.uid AND v.rev=r.workflow_rev
    LEFT JOIN issues i ON i.uid=r.issue_uid AND i.project_key=r.project_key WHERE i.uid IS NULL OR v.rev IS NULL`
  ],
  [
    'workflow_offers',
    'Offer does not match its step',
    `SELECT o.rowid AS broken FROM workflow_offers o JOIN workflow_runs r ON r.id=o.run_id
    LEFT JOIN workflow_steps s ON s.run_id=o.run_id AND s.step_id=o.step_id
    WHERE s.step_id IS NULL OR r.workflow_rev<>o.workflow_rev OR o.kind NOT IN ('wait','start-work')
      OR (o.kind='wait')<>(o.plan_json IS NULL) OR (o.plan_json IS NULL)<>(o.plan_hash IS NULL)`
  ],
  [
    'workflow_step_attempts',
    'Attempt has no step',
    'SELECT a.rowid AS broken FROM workflow_step_attempts a LEFT JOIN workflow_steps s USING(run_id,step_id) WHERE s.step_id IS NULL'
  ],
  [
    'workflow_steps',
    'Step offer not found',
    'SELECT s.rowid AS broken FROM workflow_steps s LEFT JOIN workflow_offers o ON s.offer_id=o.id AND s.run_id=o.run_id AND s.step_id=o.step_id WHERE s.offer_id IS NOT NULL AND o.id IS NULL'
  ],
  [
    'workflow_time_crossings',
    'Timer has no issue or workflow',
    'SELECT t.rowid AS broken FROM workflow_time_crossings t JOIN issues i ON i.uid=t.issue_uid LEFT JOIN workflows w ON w.uid=t.workflow_uid AND w.project_key=i.project_key WHERE w.uid IS NULL'
  ],
  [
    'issue_work_reservations',
    'Reservation has no run',
    "SELECT r.rowid AS broken FROM issue_work_reservations r LEFT JOIN workflow_runs w ON w.id=r.holder_ref AND w.issue_uid=r.issue_uid WHERE r.holder='workflow' AND w.id IS NULL"
  ],
  [
    'workflow_events',
    'Event refers to a missing record',
    `SELECT e.rowid AS broken FROM workflow_events e LEFT JOIN issues i ON i.uid=e.issue_uid AND i.project_key=e.project_key
    LEFT JOIN workflow_runs r ON r.id=e.run_id AND r.project_key=e.project_key
    LEFT JOIN workflows w ON w.uid=e.workflow_uid AND w.project_key=e.project_key
    WHERE (e.issue_uid IS NOT NULL AND i.uid IS NULL) OR (e.run_id IS NOT NULL AND r.id IS NULL) OR (e.workflow_uid IS NOT NULL AND w.uid IS NULL)`
  ],
  [
    'workflow_change_log',
    'Change has no issue',
    `SELECT c.rowid AS broken FROM workflow_change_log c LEFT JOIN project_key_aliases a ON c.project_key=a.old_key
    LEFT JOIN issues i ON i.uid=c.issue_uid AND i.project_key=coalesce(a.project_key,c.project_key) WHERE i.uid IS NULL`
  ]
]

// Validate historical approvals without consulting a live provider. Use indexed lookups
// so the number of old plans does not determine the amount of memory needed.
function checkPlans(db) {
  const snapshot = db.prepare(
    'SELECT 1 FROM workflow_pipeline_snapshots WHERE pipeline_id=? AND rev=? AND content_hash=?'
  )
  const plans = db.prepare(`
    SELECT 'workflow_offers' AS source, rowid AS ordinal, plan_json, plan_hash FROM workflow_offers WHERE plan_json IS NOT NULL
    UNION ALL SELECT 'workflow_steps',rowid,plan_json,NULL FROM workflow_steps WHERE plan_json IS NOT NULL
    UNION ALL SELECT 'workflow_runs',rowid,preapproved_plan_json,NULL FROM workflow_runs WHERE preapproved_plan_json IS NOT NULL`)
  for (const row of plans.iterate()) {
    const refuse = (reason) => refusalAt(db, row.source, row.ordinal, new ImportRefusal(reason))
    const plan = JSON.parse(row.plan_json)
    if (
      !record(plan) ||
      digest(planContent(plan)) !== plan.hash ||
      (row.plan_hash !== null && plan.hash !== row.plan_hash)
    ) {
      throw refuse('Invalid workflow plan')
    }
    const { pipelineId, pipelineRev, pipelineHash } = plan
    if (pipelineId === null && pipelineRev === null && pipelineHash === null) {
      continue
    }
    if (
      typeof pipelineId !== 'string' ||
      !Number.isSafeInteger(pipelineRev) ||
      typeof pipelineHash !== 'string' ||
      !snapshot.get(pipelineId, pipelineRev, pipelineHash)
    ) {
      throw refuse('Unresolved workflow pipeline snapshot')
    }
  }
}

export function checkReferences(db, tables) {
  const revision = db.prepare("SELECT value FROM meta WHERE key='revision'").get()?.value
  if (!/^\d+$/.test(revision) || !Number.isSafeInteger(Number(revision))) {
    throw new Error('Invalid revision')
  }
  for (const table of tables) {
    if (partitions[table] || table === 'workflow_change_log') {
      continue
    }
    const unowned = db
      .prepare(
        `SELECT t.rowid AS broken FROM ${table} t LEFT JOIN projects p ON t.project_key=p.project_key WHERE p.project_key IS NULL LIMIT 1`
      )
      .get()
    if (unowned) {
      const refusal = new ImportRefusal(`Unknown project in ${table}`)
      throw refusalAt(db, table, unowned.broken, refusal)
    }
  }
  db.exec(`CREATE TEMP TABLE subjects AS
     SELECT uid,project_key,prefix||'-'||number AS ref FROM issues JOIN projects USING(project_key)
     UNION ALL SELECT uid,project_key,prefix||'-D'||number FROM decisions JOIN projects USING(project_key);
    CREATE INDEX temp.subject_uid ON subjects(uid);
    CREATE INDEX temp.subject_ref ON subjects(project_key,ref COLLATE NOCASE);`)
  checkPlans(db)
  for (const [table, reason, query] of brokenReferences) {
    const found = db.prepare(`${query} LIMIT 1`).get()
    if (found) {
      throw refusalAt(db, table, found.broken, new ImportRefusal(reason))
    }
  }
}

// The source checksum precedes sequence repairs and quarantine. Bind the resulting
// schema and rows separately so a previously sealed generation can be resumed safely.
export function sealedChecksum(db, receipt) {
  const hash = createHash('sha256').update(JSON.stringify(receipt))
  const schema = db
    .prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name')
    .all()
  hash.update(JSON.stringify(schema))
  for (const { type, name } of schema) {
    if (type !== 'table' || name === 'setup') {
      continue
    }
    if (!/^[a-z_]+$/.test(name)) {
      throw new Error('Invalid staged table')
    }
    hash.update(name)
    for (const row of db
      .prepare(`SELECT rowid AS ordinal, * FROM "${name}" ORDER BY rowid`)
      .iterate()) {
      hash
        .update(
          JSON.stringify(
            Object.values(row).map((value) =>
              value instanceof Uint8Array ? createHash('sha256').update(value).digest('hex') : value
            )
          )
        )
        .update('\n')
    }
  }
  return hash.digest('hex')
}
