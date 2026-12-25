import { z } from 'zod'
import {
  CHECK_SIGNAL,
  checkControlParams,
  checkStatusParams,
  checkTaskState,
  checkWaitParams
} from '../../shared/plugins/plugin-check-contract'
import type { ScopedSqliteDatabase } from '../fork-heimdall/scoped-sqlite-database'
import {
  checkBinding,
  checkExpectation,
  type CheckBinding,
  type CheckTask
} from './plugin-check-identity'
import { grantedKey, openJobWait, settleJobWait, type Key } from './plugin-job-waits'
import type { WorkflowIdentity } from './plugin-workflow-store'

export type Database = ReturnType<ScopedSqliteDatabase['connection']>

export const MINUTE = 60_000
export const RETAINED = 30 * 24 * 60 * MINUTE
/** An older workspace read is repeated before the job can start. */
const WORKSPACE_FRESH = MINUTE

// Additive tables at store version 1, like the job waits they feed.
export const checkWaitTables = `
CREATE TABLE IF NOT EXISTS check_tasks(
  owner TEXT NOT NULL, project TEXT NOT NULL, task TEXT NOT NULL,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('active','paused','over_budget','stopped')),
  updated INTEGER NOT NULL,
  PRIMARY KEY(owner,project,task)) STRICT;
CREATE TABLE IF NOT EXISTS check_waits(
  owner TEXT NOT NULL, project TEXT NOT NULL, operation TEXT NOT NULL,
  occurrence TEXT NOT NULL, attempt INTEGER NOT NULL,
  scope TEXT NOT NULL, job TEXT NOT NULL,
  task TEXT NOT NULL, generation INTEGER NOT NULL,
  run TEXT NOT NULL, binding TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('following','evidence','delivered','closed')),
  reason TEXT, result TEXT,
  reads INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL, due INTEGER NOT NULL,
  observed INTEGER, verified INTEGER,
  opened INTEGER NOT NULL, settled INTEGER,
  PRIMARY KEY(owner,project,operation,occurrence,attempt)) STRICT;
CREATE INDEX IF NOT EXISTS check_waits_due ON check_waits(scope,state,due);
`

export const KEY = 'owner=? AND project=? AND operation=? AND occurrence=? AND attempt=?'
export const FOUND =
  'c.owner=? AND c.project=? AND c.operation=? AND c.occurrence=? AND c.attempt=?'
export const SAME_KEY = (left: string, right: string) =>
  ['owner', 'project', 'operation', 'occurrence', 'attempt']
    .map((column) => `${left}.${column}=${right}.${column}`)
    .join(' AND ')
const TASK = 't.owner=c.owner AND t.project=c.project AND t.task=c.task'

export const OPEN_JOB_WAIT = `EXISTS(SELECT 1 FROM job_waits AS w WHERE ${SAME_KEY('w', 'c')}
  AND w.scope=c.scope AND w.job=c.job AND w.state='open')`
export const WOKEN_JOB_WAIT = `EXISTS(SELECT 1 FROM job_waits AS w WHERE ${SAME_KEY('w', 'c')}
  AND w.state='woken')`
export const ACTIVE_TASK = `EXISTS(SELECT 1 FROM check_tasks AS t WHERE ${TASK} AND t.state='active')`

/** A woken job stays queued while its task is held or its workspace has not just been read. */
export const heldCheckWake = `EXISTS(SELECT 1 FROM check_waits AS c
  JOIN job_waits AS w ON ${SAME_KEY('w', 'c')} JOIN check_tasks AS t ON ${TASK}
  WHERE w.scope=jobs.scope AND w.job=jobs.id AND w.state='woken' AND c.state='delivered'
  AND (t.state<>'active' OR c.verified<=?))`
export const checkWakeCutoff = (now: number) => now - WORKSPACE_FRESH

const row = z.object({
  owner: z.string(),
  project: z.string(),
  operation: z.string(),
  occurrence: z.string(),
  attempt: z.number(),
  scope: z.string(),
  job: z.string(),
  task: z.string(),
  generation: z.number(),
  binding: z.string().transform((text) => checkBinding.parse(JSON.parse(text))),
  state: z.enum(['following', 'evidence', 'delivered', 'closed']),
  reason: z.string().nullable(),
  result: z
    .string()
    .transform((text) => z.json().parse(JSON.parse(text)))
    .nullable(),
  reads: z.number(),
  failures: z.number(),
  expires: z.number(),
  due: z.number(),
  opened: z.number()
})
export type CheckWaitRow = z.infer<typeof row>
const COLUMNS = Object.keys(row.shape)
  .map((column) => `c.${column}`)
  .join(',')
const taskRow = z.object({ generation: z.number(), state: checkTaskState })

export const keyOf = (wait: CheckWaitRow): Key => [
  wait.owner,
  wait.project,
  wait.operation,
  wait.occurrence,
  wait.attempt
]
export const occurrenceOf = (wait: CheckWaitRow) => ({
  projectKey: wait.project,
  operationId: wait.operation,
  occurrence: wait.occurrence,
  attempt: wait.attempt
})
export const taskOf = (wait: CheckWaitRow): CheckTask => ({
  id: wait.task,
  generation: wait.generation
})
export const runText = (run: CheckBinding['run']) =>
  JSON.stringify([run.repoId, run.provider, run.repository, run.runId])

export function selectCheckWaits(db: Database, where: string, ...values: (string | number)[]) {
  return db
    .prepare(`SELECT ${COLUMNS} FROM check_waits AS c WHERE ${where}`)
    .all(...values)
    .map((found) => row.parse(found))
}

export function findCheckTask(db: Database, owner: string, project: string, task: string) {
  const found = db
    .prepare('SELECT generation,state FROM check_tasks WHERE owner=? AND project=? AND task=?')
    .get(owner, project, task)
  return found ? taskRow.parse(found) : null
}

/** Ends a wait with no wake, or takes back a wake whose job has not finished with it. */
export function closeCheckWait(db: Database, wait: CheckWaitRow, reason: string, now: number) {
  db.prepare(`UPDATE check_waits SET state='closed',reason=?,settled=? WHERE ${KEY}`).run(
    reason,
    now,
    ...keyOf(wait)
  )
  const live = db
    .prepare(`SELECT 1 FROM job_waits WHERE ${KEY} AND scope=? AND job=? AND state<>'closed'`)
    .get(...keyOf(wait), wait.scope, wait.job)
  if (live) {
    db.prepare(
      "UPDATE jobs SET state='cancelled',token=NULL WHERE scope=? AND id=? AND state NOT IN ('done','cancelled')"
    ).run(wait.scope, wait.job)
    settleJobWait(db, wait.scope, wait.job, now, true)
  }
}

/** Saves the controller's state. A later generation takes the task over from every earlier wait. */
function controlTask(
  db: Database,
  owner: string,
  project: string,
  task: CheckTask,
  state: z.infer<typeof checkTaskState>,
  now: number
) {
  const prior = findCheckTask(db, owner, project, task.id)
  if (prior && prior.generation > task.generation) {
    throw new Error('controller_superseded')
  }
  if (prior?.generation === task.generation && prior.state === 'stopped' && state !== 'stopped') {
    throw new Error('task_stopped')
  }
  db.prepare('INSERT OR REPLACE INTO check_tasks VALUES(?,?,?,?,?,?)').run(
    owner,
    project,
    task.id,
    task.generation,
    state,
    now
  )
  const ended = selectCheckWaits(
    db,
    `c.owner=? AND c.project=? AND c.task=? AND (c.generation<? OR ?='stopped')
      AND (c.state IN ('following','evidence') OR (c.state='delivered' AND ${WOKEN_JOB_WAIT}))`,
    owner,
    project,
    task.id,
    task.generation,
    state
  )
  for (const wait of ended) {
    closeCheckWait(
      db,
      wait,
      wait.generation < task.generation ? 'controller_superseded' : 'task_stopped',
      now
    )
  }
  return ended.length
}

export function controlCheckTask(
  db: Database,
  identity: WorkflowIdentity,
  input: unknown,
  now: number
) {
  const { projectKey, task, state } = checkControlParams.parse(input)
  if (!identity.waits?.projects.includes(projectKey)) {
    throw new Error('scope_denied')
  }
  return {
    state,
    cancelled: controlTask(db, identity.waits.owner, projectKey, task, state, now)
  }
}

const openCheckWaitParams = z.strictObject({
  request: checkWaitParams,
  binding: checkBinding
})

/** Saves which check the job waits for in the same transaction that parks the job. */
export function openCheckWait(
  db: Database,
  identity: WorkflowIdentity,
  input: unknown,
  now: number,
  requireLease: () => string
) {
  const { request, binding } = openCheckWaitParams.parse(input)
  const { lease, checkpoint, wait, task, budget } = request
  const key = grantedKey(identity, wait)
  if (budget.expiresAt <= now || budget.expiresAt > now + RETAINED) {
    throw new Error('invalid_expiry')
  }
  const prior = selectCheckWaits(db, FOUND, ...key)[0]
  if (
    prior &&
    (JSON.stringify(prior.binding) !== JSON.stringify(binding) ||
      prior.task !== task.id ||
      prior.generation !== task.generation)
  ) {
    throw new Error('revision_conflict')
  }
  const current = findCheckTask(db, key[0], key[1], task.id)
  // A wait never lifts a pause, not even a new controller's: only an explicit control call does.
  const held = current?.state ?? 'active'
  if (held === 'stopped') {
    throw new Error('task_stopped')
  }
  controlTask(db, key[0], key[1], task, held, now)
  if (prior?.state !== 'delivered') {
    if (db.prepare(`SELECT 1 FROM job_waits WHERE ${KEY} AND state='woken'`).get(...key)) {
      throw new Error('revision_conflict')
    }
    // Only the host may answer a check, so a signal the plugin left on this key is not evidence.
    db.prepare(`DELETE FROM job_signals WHERE ${KEY} AND acknowledged IS NULL`).run(...key)
  }
  const state = openJobWait(
    db,
    identity,
    { lease, checkpoint, wait: { ...wait, signal: CHECK_SIGNAL } },
    now,
    requireLease
  )
  if (prior) {
    // Registered again after a grant change: the evidence and the budget already spent stay.
    db.prepare(`UPDATE check_waits SET scope=?,job=? WHERE ${KEY}`).run(
      identity.scope,
      lease.jobId,
      ...key
    )
  } else {
    db.prepare(
      `INSERT INTO check_waits(owner,project,operation,occurrence,attempt,scope,job,task,generation,
      run,binding,state,reads,expires,due,opened) VALUES(?,?,?,?,?,?,?,?,?,?,?,'following',?,?,?,?)`
    ).run(
      ...key,
      identity.scope,
      lease.jobId,
      task.id,
      task.generation,
      runText(binding.run),
      JSON.stringify(binding),
      budget.reads,
      budget.expiresAt,
      now,
      now
    )
  }
  return { state, expected: checkExpectation(binding, task) }
}

export function checkWaitStatus(db: Database, identity: WorkflowIdentity, input: unknown) {
  const key = grantedKey(identity, checkStatusParams.parse(input))
  const wait = selectCheckWaits(db, FOUND, ...key)[0]
  if (!wait) {
    return null
  }
  const held = findCheckTask(db, wait.owner, wait.project, wait.task)?.state
  return {
    state: wait.state,
    reason: wait.state !== 'closed' && held && held !== 'active' ? held : wait.reason,
    task: taskOf(wait),
    readsLeft: wait.reads,
    expected: checkExpectation(wait.binding, taskOf(wait)),
    result: wait.result
  }
}

export function purgeCheckWaits(db: Database, identity: WorkflowIdentity) {
  db.prepare('DELETE FROM check_waits WHERE scope=?').run(identity.scope)
  if (identity.waits) {
    db.prepare('DELETE FROM check_waits WHERE owner=?').run(identity.waits.owner)
    db.prepare('DELETE FROM check_tasks WHERE owner=?').run(identity.waits.owner)
  }
}
