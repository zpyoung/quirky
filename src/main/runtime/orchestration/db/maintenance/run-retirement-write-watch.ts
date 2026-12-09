import type { OrchestrationDb } from '../orchestration-db'

const TRACKED = 'run_retirement_tracked'
const DIRTY = 'run_retirement_dirty'

// Trigger bodies may not qualify the tables they write; a TEMP trigger finds its TEMP tables first.
const watched = (key: string): string =>
  `INSERT OR IGNORE INTO ${DIRTY}(key)
   SELECT ${key} WHERE EXISTS (SELECT 1 FROM ${TRACKED} WHERE key = ${key});`
const byRun =
  (column: string) =>
  (row: string): string =>
    watched(`'run:' || ${row}.${column}`)
const byDispatch =
  (...columns: string[]) =>
  (row: string): string =>
    columns.map((column) => watched(`'dispatch:' || ${row}.${column}`)).join(' ')
const byPrincipal = (row: string): string => watched(`'principal:' || ${row}.principal_id`)

// Every row a retirement deletes or reads to keep a Run, keyed to its Run, one of its Dispatches or
// legacy principals, or a mailbox. Dispatch and principal keys are taken when the watch starts, so
// they still match once those rows are deleted.
const WATCHED_TABLES: readonly { table: string; mark: (row: string) => string }[] = [
  { table: 'runs', mark: byRun('id') },
  ...[
    'tasks',
    'dispatch_contexts',
    'messages',
    'deliveries',
    'question_threads',
    'decision_gates',
    'run_coordinator_handles',
    'legacy_compatibility_principals'
  ].map((table) => ({ table, mark: byRun('run_id') })),
  { table: 'legacy_adoptions', mark: byRun('adopted_run_id') },
  ...[
    'worker_terminal_archives',
    'federation_relay_items',
    'remote_questions',
    'remote_dispatch_attachments',
    'attempt_observation_facts',
    'federated_dispatches',
    'worker_dispatches'
  ].map((table) => ({ table, mark: byDispatch('dispatch_id') })),
  {
    table: 'worker_terminal_resources',
    mark: byDispatch('owner_dispatch_id', 'origin_dispatch_id')
  },
  { table: 'legacy_operation_receipts', mark: byPrincipal },
  { table: 'legacy_mail_receipts', mark: byPrincipal },
  {
    table: 'structured_pointer_operations',
    mark: (row) => watched(`${row}.mailbox_handle`)
  }
]

function triggersSql(): string {
  return WATCHED_TABLES.flatMap(({ table, mark }) =>
    [
      { name: 'insert', event: 'AFTER INSERT', rows: ['NEW'] },
      { name: 'delete', event: 'AFTER DELETE', rows: ['OLD'] },
      { name: 'update', event: 'AFTER UPDATE', rows: ['OLD', 'NEW'] }
    ].map(
      ({ name, event, rows }) => `CREATE TEMP TRIGGER IF NOT EXISTS run_retirement_${table}_${name}
${event} ON main.${table} WHEN EXISTS (SELECT 1 FROM ${TRACKED})
BEGIN ${rows.map(mark).join(' ')} END;`
    )
  ).join('\n')
}

const installed = new WeakSet<OrchestrationDb>()

// Connection-local, so they see every write only because this connection is the database's one
// writer; they roll back with their write, and nothing persists for older builds.
function install(db: OrchestrationDb): void {
  if (installed.has(db)) {
    return
  }
  db.db.exec(`CREATE TEMP TABLE IF NOT EXISTS ${TRACKED}(key TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TEMP TABLE IF NOT EXISTS ${DIRTY}(key TEXT PRIMARY KEY) WITHOUT ROWID;
    ${triggersSql()}`)
  installed.add(db)
}

/** Starts noticing any write to the Run's rows, until `unwatchRetiringRun`. */
export function watchRetiringRun(db: OrchestrationDb, runId: string): void {
  install(db)
  db.db.exec(`DELETE FROM temp.${TRACKED}; DELETE FROM temp.${DIRTY}`)
  db.db.prepare(`INSERT INTO temp.${TRACKED} VALUES ('run:' || ?)`).run(runId)
  db.db
    .prepare(
      `INSERT INTO temp.${TRACKED}
         SELECT 'dispatch:' || id FROM dispatch_contexts WHERE run_id = ?1
         UNION SELECT 'principal:' || id FROM legacy_compatibility_principals
           -- Its every role, so the lookup can use the (role, run_id) index.
           WHERE role IN ('coordinator', 'worker') AND run_id = ?1`
    )
    .run(runId)
}

/** Whether a mailbox is the retiring Run's own or one of its Dispatches'. */
export function isRetiringRunMailbox(db: OrchestrationDb, mailbox: string): boolean {
  return Boolean(db.db.prepare(`SELECT 1 FROM temp.${TRACKED} WHERE key = ?`).get(mailbox))
}

/** Whether anything wrote to the Run since the last `forgetRetiringRunWrites`. */
export function isRetiringRunWritten(db: OrchestrationDb): boolean {
  return Boolean(db.db.prepare(`SELECT 1 FROM temp.${DIRTY} LIMIT 1`).get())
}

/** Retirement's own deletes mark the Run too; each step forgets them before it commits. */
export function forgetRetiringRunWrites(db: OrchestrationDb): void {
  db.db.prepare(`DELETE FROM temp.${DIRTY}`).run()
}

export function unwatchRetiringRun(db: OrchestrationDb): void {
  db.db.exec(`DELETE FROM temp.${TRACKED}; DELETE FROM temp.${DIRTY}`)
}
