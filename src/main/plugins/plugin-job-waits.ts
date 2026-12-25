import { z } from 'zod'
import {
  jobSignalParams,
  jobWaitParams,
  jobWake,
  type JobOccurrenceKey,
  type JobWake
} from '../../shared/plugins/plugin-job-contract'
import type { ScopedSqliteDatabase } from '../fork-heimdall/scoped-sqlite-database'
import type { WorkflowIdentity } from './plugin-workflow-store'

type Database = ReturnType<ScopedSqliteDatabase['connection']>

const DAY = 86_400_000
const RETAINED = 30 * DAY
const LIMIT = 1000
// Leaves room for the wake beside the checkpoint in one 1 MiB claim.
const MAX_CHECKPOINT_BYTES = 896 * 1024

// Additive tables at store version 1, so an older host can still write the file.
export const jobWaitTables = `
CREATE TABLE IF NOT EXISTS job_waits(
  owner TEXT NOT NULL, project TEXT NOT NULL, operation TEXT NOT NULL,
  occurrence TEXT NOT NULL, attempt INTEGER NOT NULL,
  scope TEXT NOT NULL, job TEXT NOT NULL,
  type TEXT NOT NULL, version INTEGER NOT NULL,
  deadline INTEGER,
  state TEXT NOT NULL CHECK(state IN ('open','woken','closed')),
  outcome TEXT CHECK(outcome IN ('signal','timeout','cancelled')),
  opened INTEGER NOT NULL, settled INTEGER,
  PRIMARY KEY(owner,project,operation,occurrence,attempt)) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS job_waits_live ON job_waits(scope,job) WHERE state<>'closed';
CREATE INDEX IF NOT EXISTS job_waits_due ON job_waits(scope,state,deadline);
CREATE TABLE IF NOT EXISTS job_signals(
  owner TEXT NOT NULL, project TEXT NOT NULL, operation TEXT NOT NULL,
  occurrence TEXT NOT NULL, attempt INTEGER NOT NULL,
  type TEXT NOT NULL, version INTEGER NOT NULL,
  digest TEXT NOT NULL, payload TEXT,
  received INTEGER NOT NULL, expires INTEGER NOT NULL, acknowledged INTEGER,
  PRIMARY KEY(owner,project,operation,occurrence,attempt)) STRICT;
CREATE INDEX IF NOT EXISTS job_signals_expiry ON job_signals(expires);
`

const KEY = 'owner=? AND project=? AND operation=? AND occurrence=? AND attempt=?'
const WAIT_COLUMNS =
  'owner,project,operation,occurrence,attempt,scope,job,type,version,deadline,state,outcome'
const waitRow = z.object({
  owner: z.string(),
  project: z.string(),
  operation: z.string(),
  occurrence: z.string(),
  attempt: z.number(),
  scope: z.string(),
  job: z.string(),
  type: z.string(),
  version: z.number(),
  deadline: z.number().nullable(),
  state: z.enum(['open', 'woken', 'closed']),
  outcome: z.enum(['signal', 'timeout', 'cancelled']).nullable()
})
type WaitRow = z.infer<typeof waitRow>
const signalRow = z.object({
  type: z.string(),
  version: z.number(),
  digest: z.string(),
  payload: z.string().nullable(),
  received: z.number(),
  acknowledged: z.number().nullable()
})
export type Key = [string, string, string, string, number]

const keyOf = (w: WaitRow): Key => [w.owner, w.project, w.operation, w.occurrence, w.attempt]

export function grantedKey(identity: WorkflowIdentity, key: JobOccurrenceKey): Key {
  if (!identity.waits?.projects.includes(key.projectKey)) {
    throw new Error('scope_denied')
  }
  return [identity.waits.owner, key.projectKey, key.operationId, key.occurrence, key.attempt]
}

function findWait(db: Database, key: Key) {
  const row = db.prepare(`SELECT ${WAIT_COLUMNS} FROM job_waits WHERE ${KEY}`).get(...key)
  return row ? waitRow.parse(row) : null
}

function liveWait(db: Database, scope: string, job: string) {
  const row = db
    .prepare(`SELECT ${WAIT_COLUMNS} FROM job_waits WHERE scope=? AND job=? AND state<>'closed'`)
    .get(scope, job)
  return row ? waitRow.parse(row) : null
}

function findSignal(db: Database, key: Key) {
  const row = db
    .prepare(
      `SELECT type,version,digest,payload,received,acknowledged FROM job_signals WHERE ${KEY}`
    )
    .get(...key)
  return row ? signalRow.parse(row) : null
}

/** The only path to a wake, so a signal and a deadline cannot both win. */
function wake(db: Database, wait: WaitRow, outcome: 'signal' | 'timeout', now: number) {
  const queued = db
    .prepare("UPDATE jobs SET state='queued',due=? WHERE scope=? AND id=? AND state='paused'")
    .run(now, wait.scope, wait.job)
  const woken = Boolean(queued.changes)
  db.prepare(`UPDATE job_waits SET state=?,outcome=?,settled=? WHERE ${KEY} AND state='open'`).run(
    woken ? 'woken' : 'closed',
    woken ? outcome : 'cancelled',
    now,
    ...keyOf(wait)
  )
  return woken
}

function takeStoredSignal(db: Database, wait: WaitRow, now: number) {
  const signal = findSignal(db, keyOf(wait))
  if (!signal) {
    return false
  }
  if (signal.type !== wait.type || signal.version !== wait.version) {
    db.prepare(`DELETE FROM job_signals WHERE ${KEY}`).run(...keyOf(wait))
    return false
  }
  // Evidence received at or after the deadline is a timeout, which the next claim records.
  // Capped at now, so a clock moved back cannot make early evidence late.
  if (wait.deadline !== null && Math.min(signal.received, now) >= wait.deadline) {
    return false
  }
  return wake(db, wait, 'signal', now)
}

/** A saved checkpoint is the proof that the plugin applied the wake it was given. */
export function settleJobWait(
  db: Database,
  scope: string,
  job: string,
  now: number,
  cancelled = false
) {
  const wait = liveWait(db, scope, job)
  if (!wait) {
    return
  }
  db.prepare(`UPDATE job_waits SET state='closed',outcome=?,settled=? WHERE ${KEY}`).run(
    cancelled ? 'cancelled' : wait.outcome,
    now,
    ...keyOf(wait)
  )
  // The id and digest stay, so a late duplicate is still recognised.
  db.prepare(
    `UPDATE job_signals SET payload=NULL,acknowledged=?,expires=? WHERE ${KEY} AND acknowledged IS NULL`
  ).run(now, now + RETAINED, ...keyOf(wait))
}

function pruneSignals(db: Database, now: number) {
  db.prepare(
    `DELETE FROM job_signals WHERE expires<=? AND NOT (acknowledged IS NULL AND EXISTS(
      SELECT 1 FROM job_waits w WHERE w.owner=job_signals.owner AND w.project=job_signals.project
      AND w.operation=job_signals.operation AND w.occurrence=job_signals.occurrence
      AND w.attempt=job_signals.attempt AND w.state='woken'))`
  ).run(now)
}

export function openJobWait(
  db: Database,
  identity: WorkflowIdentity,
  input: unknown,
  now: number,
  requireLease: () => string
): 'waiting' | 'woken' {
  const { checkpoint, wait } = jobWaitParams.parse(input)
  const key = grantedKey(identity, wait)
  const jobId = requireLease()
  const saved = JSON.stringify(checkpoint)
  if (Buffer.byteLength(saved) > MAX_CHECKPOINT_BYTES) {
    throw new Error('payload_too_large')
  }
  pruneSignals(db, now)
  const prior = findWait(db, key)
  if (prior) {
    if (prior.state === 'closed' || (prior.scope === identity.scope && prior.job === jobId)) {
      throw new Error('occurrence_closed')
    }
    if (prior.scope === identity.scope) {
      throw new Error('revision_conflict')
    }
  }
  settleJobWait(db, identity.scope, jobId, now)
  if (prior) {
    // Kept, the old job would hold its operation id if the earlier grants came back.
    db.prepare('DELETE FROM jobs WHERE scope=? AND id=?').run(prior.scope, prior.job)
  }
  const live = db
    .prepare("SELECT count(*) AS n FROM job_waits WHERE scope=? AND state<>'closed'")
    .get(identity.scope)
  if (Number(live?.n) >= LIMIT) {
    throw new Error('quota_exceeded')
  }
  db.prepare(
    "UPDATE jobs SET state='paused',checkpoint=?,due=?,token=NULL,attempts=0 WHERE scope=? AND id=?"
  ).run(saved, wait.deadline ?? now, identity.scope, jobId)
  // A key settles once, so a wake moves to the new job with its outcome.
  if (prior?.state === 'woken') {
    db.prepare(`UPDATE job_waits SET scope=?,job=? WHERE ${KEY}`).run(identity.scope, jobId, ...key)
    db.prepare("UPDATE jobs SET state='queued',due=? WHERE scope=? AND id=?").run(
      now,
      identity.scope,
      jobId
    )
    return 'woken'
  }
  db.prepare(`DELETE FROM job_waits WHERE ${KEY}`).run(...key)
  db.prepare(
    `INSERT INTO job_waits(owner,project,operation,occurrence,attempt,scope,job,type,version,deadline,state,opened)
    VALUES(?,?,?,?,?,?,?,?,?,?,'open',?)`
  ).run(
    ...key,
    identity.scope,
    jobId,
    wait.signal.name,
    wait.signal.version,
    wait.deadline ?? null,
    now
  )
  const early = findSignal(db, key)
  if (early && early.acknowledged !== null) {
    throw new Error('occurrence_closed')
  }
  const opened = findWait(db, key)
  return opened && takeStoredSignal(db, opened, now) ? 'woken' : 'waiting'
}

export function depositJobSignal(
  db: Database,
  identity: WorkflowIdentity,
  input: unknown,
  now: number,
  digest: string
): 'stored' | 'woken' | 'closed' {
  const signal = jobSignalParams.parse(input)
  const key = grantedKey(identity, signal)
  const { name, version } = signal.signal
  pruneSignals(db, now)
  const wait = findWait(db, key)
  const prior = findSignal(db, key)
  if (prior) {
    if (prior.digest !== digest) {
      throw new Error('revision_conflict')
    }
    if (prior.type !== name || prior.version !== version) {
      throw new Error('unsupported_schema')
    }
    if (!wait || wait.state === 'open') {
      return 'stored'
    }
    return wait.outcome === 'signal' ? 'woken' : 'closed'
  }
  if (wait && wait.state !== 'open') {
    return 'closed'
  }
  const expires = signal.expiresAt ?? now + 7 * DAY
  if (expires <= now || expires > now + RETAINED) {
    throw new Error('invalid_expiry')
  }
  // A wait left in an earlier grant scope takes the signal only once it is registered again.
  const here = wait?.scope === identity.scope ? wait : null
  if (here) {
    if (here.type !== name || here.version !== version) {
      throw new Error('unsupported_schema')
    }
    if (here.deadline !== null && here.deadline <= now) {
      wake(db, here, 'timeout', now)
      return 'closed'
    }
  }
  const unread = db
    .prepare(
      'SELECT count(*) AS n FROM job_signals WHERE owner=? AND project=? AND acknowledged IS NULL'
    )
    .get(key[0], key[1])
  if (Number(unread?.n) >= LIMIT) {
    throw new Error('quota_exceeded')
  }
  db.prepare(
    `INSERT INTO job_signals(owner,project,operation,occurrence,attempt,type,version,digest,payload,received,expires)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`
  ).run(...key, name, version, digest, JSON.stringify(signal.payload), now, expires)
  if (!here) {
    return 'stored'
  }
  return wake(db, here, 'signal', now) ? 'woken' : 'closed'
}

/** Runs ahead of every claim: settles open and abandoned waits, then applies retention. */
export function reconcileJobWaits(db: Database, scope: string, now: number) {
  const abandoned = db
    .prepare(
      `SELECT ${WAIT_COLUMNS} FROM job_waits AS w WHERE scope=? AND state<>'closed' AND NOT EXISTS(
        SELECT 1 FROM jobs AS j WHERE j.scope=w.scope AND j.id=w.job AND (
          (w.state='open' AND j.state='paused') OR
          (w.state='woken' AND j.state NOT IN ('done','cancelled'))))`
    )
    .all(scope)
  for (const row of abandoned) {
    settleJobWait(db, scope, waitRow.parse(row).job, now, true)
  }
  pruneSignals(db, now)
  // Sent while other grants were in force, so nothing has compared it with its wait yet.
  const answered = db
    .prepare(
      `SELECT ${WAIT_COLUMNS} FROM job_waits AS w WHERE scope=? AND state='open' AND EXISTS(
        SELECT 1 FROM job_signals AS s WHERE s.owner=w.owner AND s.project=w.project
          AND s.operation=w.operation AND s.occurrence=w.occurrence AND s.attempt=w.attempt
          AND s.acknowledged IS NULL AND (w.deadline IS NULL OR min(s.received,?)<w.deadline))
      LIMIT 100`
    )
    .all(scope, now)
  for (const row of answered) {
    takeStoredSignal(db, waitRow.parse(row), now)
  }
  const due = db
    .prepare(
      `SELECT ${WAIT_COLUMNS} FROM job_waits WHERE scope=? AND state='open' AND deadline<=?
      ORDER BY deadline LIMIT 100`
    )
    .all(scope, now)
  for (const row of due) {
    wake(db, waitRow.parse(row), 'timeout', now)
  }
  db.prepare("DELETE FROM job_waits WHERE scope=? AND state='closed' AND settled<=?").run(
    scope,
    now - RETAINED
  )
}

export function jobWakeFor(db: Database, scope: string, job: string): JobWake | null {
  const wait = liveWait(db, scope, job)
  if (wait?.state !== 'woken') {
    return null
  }
  const key = {
    projectKey: wait.project,
    operationId: wait.operation,
    occurrence: wait.occurrence,
    attempt: wait.attempt
  }
  if (wait.outcome === 'timeout') {
    return jobWake.parse({ kind: 'timeout', key, deadline: wait.deadline })
  }
  const signal = findSignal(db, keyOf(wait))
  return jobWake.parse({
    kind: 'signal',
    key,
    signal: signal && { name: signal.type, version: signal.version },
    payload: JSON.parse(z.string().parse(signal?.payload)),
    receivedAt: signal?.received
  })
}

export function purgeJobWaits(db: Database, identity: WorkflowIdentity) {
  db.prepare('DELETE FROM job_waits WHERE scope=?').run(identity.scope)
  if (identity.waits) {
    // A job parked under other grants would keep its operation id with nothing left to wake it.
    db.prepare(
      "DELETE FROM jobs WHERE (scope,id) IN (SELECT scope,job FROM job_waits WHERE owner=? AND state<>'closed')"
    ).run(identity.waits.owner)
    db.prepare('DELETE FROM job_waits WHERE owner=?').run(identity.waits.owner)
    db.prepare('DELETE FROM job_signals WHERE owner=?').run(identity.waits.owner)
  }
}
