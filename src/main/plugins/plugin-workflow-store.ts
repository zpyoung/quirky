import type { PluginManifest } from '../../shared/plugins/plugin-manifest'
import { CHECK_SIGNAL } from '../../shared/plugins/plugin-check-contract'
import { jobSignalParams, jobWake } from '../../shared/plugins/plugin-job-contract'
import {
  depositJobSignal,
  jobWaitTables,
  jobWakeFor,
  openJobWait,
  purgeJobWaits,
  reconcileJobWaits,
  settleJobWait
} from './plugin-job-waits'
import {
  checkWaitStatus,
  checkWaitTables,
  checkWakeCutoff,
  controlCheckTask,
  heldCheckWake,
  openCheckWait,
  purgeCheckWaits
} from './plugin-check-waits'
import { deliverCheckWait, dueCheckWaits, observeCheckRun } from './plugin-check-delivery'
import {
  childAttemptFor,
  childTaskTables,
  childWorkspaceHolders,
  foldSavedChildTasks,
  purgeChildTasks
} from './plugin-child-task-store'
import { authorizeJobEffect, settleJobEffect } from './plugin-effect-receipts'
import { applyRecordSchema, checkRecordQuota } from './plugin-record-schema'
import { randomUUID, createHash } from 'node:crypto'
import { z } from 'zod'
import {
  jobSchema,
  lease,
  workflowKey,
  workflowMethods,
  writeBatch,
  type PluginJob
} from '../../shared/plugins/plugin-workflows'
import { ScopedSqliteDatabase } from '../fork-heimdall/scoped-sqlite-database'

const migration = `
CREATE TABLE owners(scope TEXT PRIMARY KEY,plugin TEXT NOT NULL);
CREATE TABLE records(scope TEXT, collection TEXT,id TEXT,revision INTEGER,schema INTEGER,value TEXT,PRIMARY KEY(scope,collection,id));
CREATE TABLE jobs(scope TEXT,id TEXT,operation TEXT,digest TEXT,handler TEXT,version INTEGER,state TEXT,due INTEGER,attempts INTEGER,checkpoint TEXT,token TEXT,generation TEXT,expires INTEGER,PRIMARY KEY(scope,id),UNIQUE(scope,operation));
CREATE INDEX due ON jobs(scope,state,due);
CREATE TABLE receipts(scope TEXT,kind TEXT,operation TEXT,digest TEXT,status TEXT,payload TEXT,result TEXT,PRIMARY KEY(scope,kind,operation));
CREATE TABLE migrations(scope TEXT,version INTEGER,checksum TEXT,PRIMARY KEY(scope,version));
`
export type WorkflowIdentity = {
  scope: string
  pluginKey: string
  projectId: string
  generation: string
  launchLimit: number
  guard: Int32Array
  range?: PluginManifest['dataSchema']
  schema: number
  handlers: { id: string; version: number }[]
  waits?: { owner: string; projects: string[] }
  checks?: boolean
}
export function operationDigest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
function decode(value: unknown) {
  return z.json().parse(JSON.parse(z.string().parse(value)))
}
function requireGrant(identity: WorkflowIdentity) {
  if (Atomics.load(identity.guard, 0) !== 1) {
    throw new Error('stale_generation')
  }
}
const record = z.strictObject({
  collection: workflowKey,
  id: workflowKey,
  revision: z.number(),
  schema: z.number(),
  value: z.string()
})
const claim = z.strictObject({ job: jobSchema, lease, wake: jobWake.optional() })
export type ClaimedJob = z.infer<typeof claim>
export const jobClaim = claim.nullable()
const operation = z.strictObject({ operationId: workflowKey, digest: z.string().length(64) })
const action = operation.extend({
  kind: z.enum(['agents.start', 'agents.message', 'projectAlerts.send']),
  lease
})
export class PluginWorkflowStore {
  private readonly database: ScopedSqliteDatabase
  private extended = false
  constructor(
    directory: string,
    private readonly quota = 100 * 1024 * 1024,
    private readonly now: () => number = Date.now
  ) {
    this.database = new ScopedSqliteDatabase({
      profileDirectory: directory,
      supportsInMemory: true,
      subdirectory: 'plugins-data',
      filename: 'workflows.sqlite',
      schemaVersion: 1,
      migrations: [migration],
      busyTimeoutMs: 250,
      missingDirectoryMessage: 'Missing plugin profile',
      readOnlyMessage: 'Newer workflow schema'
    })
  }
  private get db() {
    const db = this.database.connection()
    if (!this.extended && !this.database.isReadOnly()) {
      db.exec(jobWaitTables + checkWaitTables + childTaskTables)
      this.extended = true
    }
    return db
  }
  close() {
    this.database.close()
    this.extended = false
  }
  run(identity: WorkflowIdentity, method: string, input: unknown): unknown {
    requireGrant(identity)
    if (Buffer.byteLength(JSON.stringify(input ?? null)) > 1024 * 1024) {
      throw new Error('payload_too_large')
    }
    const db = this.db
    this.database.assertWritable()
    db.exec('BEGIN IMMEDIATE')
    try {
      if (method === 'purge') {
        const { scope, pluginKey } = identity
        purgeJobWaits(db, identity)
        purgeCheckWaits(db, identity)
        purgeChildTasks(db, identity)
        if (db.prepare('SELECT 1 FROM owners WHERE scope=? AND plugin=?').get(scope, pluginKey)) {
          db.prepare('DELETE FROM records WHERE scope=?').run(scope)
          db.prepare('DELETE FROM jobs WHERE scope=?').run(scope)
          db.prepare('DELETE FROM migrations WHERE scope=?').run(scope)
          // Retain operation IDs so a purge cannot repeat a paid launch.
          db.prepare(
            "UPDATE receipts SET status='purged', payload=NULL, result=NULL WHERE scope=? AND kind<>'session.completed'"
          ).run(scope)
        }
        requireGrant(identity)
        db.exec('COMMIT')
        return null
      }
      const changed = applyRecordSchema(db, identity)
      const value = method === 'migrate' ? null : this.execute(identity, method, input)
      if (changed || method === 'records.commit') {
        checkRecordQuota(db, identity.pluginKey, this.quota)
      }
      if (Buffer.byteLength(JSON.stringify(value ?? null)) > 1024 * 1024) {
        throw new Error('payload_too_large')
      }
      requireGrant(identity)
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  private requireLease({ scope, generation }: WorkflowIdentity, input: unknown) {
    const { jobId, token } = lease.parse(input)
    if (
      !this.db
        .prepare(
          "SELECT id FROM jobs WHERE scope=? AND generation=? AND id=? AND token=? AND state='running' AND expires>?"
        )
        .get(scope, generation, jobId, token, this.now())
    ) {
      throw new Error('stale_lease')
    }
    return jobId
  }
  private job(scope: string, id: string): PluginJob {
    const row = this.db
      .prepare(
        'SELECT id AS jobId,handler,version,state AS status,attempts,checkpoint,due AS dueAt FROM jobs WHERE scope=? AND id=?'
      )
      .get(scope, id)
    if (!row) {
      throw new Error('scope_denied')
    }
    return jobSchema.parse({ ...row, checkpoint: decode(row.checkpoint) })
  }
  private receipt(scope: string, kind: string, id: string) {
    return this.db
      .prepare(
        'SELECT operation AS operationId,digest,status,payload,result FROM receipts WHERE scope=? AND kind=? AND operation=?'
      )
      .get(scope, kind, id)
  }
  private execute(identity: WorkflowIdentity, method: string, raw: unknown): unknown {
    const { scope, generation, handlers, schema } = identity
    const db = this.db
    const spec = workflowMethods.find((s) => s.name === method)
    const args = z.record(z.string(), z.unknown()).parse(spec ? spec.params.parse(raw) : raw)
    const id = () => workflowKey.parse(args.operationId)
    switch (method) {
      case 'records.get':
      case 'records.list': {
        const collection = workflowKey.parse(args.collection)
        const one = method === 'records.get'
        const limit = one ? 1 : z.number().parse(args.limit)
        const rows = db
          .prepare(
            `SELECT collection,id,revision,schema,value FROM records WHERE scope=? AND collection=? AND id ${one ? '=' : '>'} ? ORDER BY id LIMIT ?`
          )
          .all(
            scope,
            collection,
            one ? workflowKey.parse(args.id) : (workflowKey.optional().parse(args.cursor) ?? ''),
            limit + 1
          )
        const items = rows.slice(0, limit).map((r) => {
          const row = record.parse(r)
          return { ...row, value: decode(row.value) }
        })
        return one
          ? (items[0] ?? null)
          : { items, cursor: rows.length > limit ? items.at(-1)?.id : null }
      }
      case 'records.commit': {
        if (args.lease) {
          this.requireLease(identity, args.lease)
        }
        const writes = writeBatch.parse(args.writes)
        const seen = new Set<string>()
        const revisions = writes.map((w) => {
          const key = JSON.stringify([w.collection, w.id])
          if (seen.has(key)) {
            throw new Error('revision_conflict')
          }
          seen.add(key)
          if (w.schema !== schema) {
            throw new Error('unsupported_schema')
          }
          const current = db
            .prepare('SELECT revision FROM records WHERE scope=? AND collection=? AND id=?')
            .get(scope, w.collection, w.id)
          if ((current?.revision ?? 0) !== w.expectedRevision) {
            throw new Error('revision_conflict')
          }
          const next = w.expectedRevision + 1
          db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?,?,?,?)').run(
            scope,
            w.collection,
            w.id,
            next,
            w.schema,
            JSON.stringify(w.value)
          )
          return next
        })
        return { revisions }
      }
      case 'jobs.enqueue': {
        const data = z
          .strictObject({
            handler: workflowKey,
            version: z.number(),
            dueAt: z.number(),
            operationId: workflowKey,
            checkpoint: z.json()
          })
          .parse(args)
        if (!handlers.some((h) => h.id === data.handler && h.version === data.version)) {
          throw new Error('unsupported_handler')
        }
        const digest = operationDigest(data)
        const prior = db
          .prepare('SELECT id,digest FROM jobs WHERE scope=? AND operation=?')
          .get(scope, id())
        if (prior) {
          if (prior.digest !== digest) {
            throw new Error('revision_conflict')
          }
          if (data.operationId === `activate:${operationDigest([data.handler, data.version])}`) {
            db.prepare(
              "UPDATE jobs SET state='queued',attempts=0,due=?,generation=?,token=NULL,expires=NULL WHERE scope=? AND id=? AND state IN ('paused','running') AND attempts>=5 AND generation<>?"
            ).run(this.now(), generation, scope, prior.id, generation)
          }
          return this.job(scope, z.string().parse(prior.id))
        }
        const jobId = randomUUID()
        db.prepare("INSERT INTO jobs VALUES(?,?,?,?,?,?,'queued',?,0,?,NULL,NULL,NULL)").run(
          scope,
          jobId,
          id(),
          digest,
          data.handler,
          data.version,
          data.dueAt,
          JSON.stringify(data.checkpoint)
        )
        return this.job(scope, jobId)
      }
      case 'claim': {
        const now = this.now()
        reconcileJobWaits(db, scope, now)
        db.prepare(
          "UPDATE jobs SET state=CASE WHEN attempts>=5 THEN 'paused' ELSE 'queued' END,token=NULL WHERE scope=? AND state='running' AND (expires<=? OR generation<>?)"
        ).run(scope, now, generation)
        // A woken job waits for its handler version instead of being paused with its evidence.
        for (const row of db
          .prepare(
            `SELECT id,handler,version FROM jobs WHERE scope=? AND state='queued'
            AND (due<=? OR EXISTS(SELECT 1 FROM job_waits AS w WHERE w.scope=jobs.scope
              AND w.job=jobs.id AND w.state<>'closed' AND w.state='woken'))
            AND NOT EXISTS(SELECT 1 FROM job_waits AS w WHERE w.scope=jobs.scope AND w.job=jobs.id
              AND w.state<>'closed' AND w.state='woken'
              AND jobs.handler||'@'||jobs.version NOT IN (SELECT value FROM json_each(?)))
            AND NOT ${heldCheckWake}
            ORDER BY due,id LIMIT 100`
          )
          .all(
            scope,
            now,
            JSON.stringify(handlers.map((h) => `${h.id}@${h.version}`)),
            checkWakeCutoff(now)
          )) {
          const jobId = z.uuid().parse(row.id)
          if (!handlers.some((h) => h.id === row.handler && h.version === row.version)) {
            db.prepare("UPDATE jobs SET state='paused' WHERE scope=? AND id=?").run(scope, jobId)
            continue
          }
          const token = randomUUID()
          db.prepare(
            "UPDATE jobs SET state='running',generation=?,token=?,expires=?,attempts=attempts+1 WHERE scope=? AND id=?"
          ).run(generation, token, now + 60000, scope, jobId)
          const wake = jobWakeFor(db, scope, jobId)
          return { job: this.job(scope, jobId), lease: { jobId, token }, ...(wake ? { wake } : {}) }
        }
        return null
      }
      case 'jobs.verify': {
        const jobId = this.requireLease(identity, args.lease)
        const row = db.prepare('SELECT expires FROM jobs WHERE scope=? AND id=?').get(scope, jobId)
        return { expiresAt: z.number().parse(row?.expires) }
      }
      case 'jobs.checkpoint': {
        const jobId = this.requireLease(identity, args.lease)
        const status = z.enum(['queued', 'done', 'paused']).parse(args.status)
        const due = z.number().optional().parse(args.dueAt) ?? this.now()
        db.prepare(
          'UPDATE jobs SET state=?,checkpoint=?,due=?,token=NULL,attempts=0 WHERE scope=? AND id=?'
        ).run(
          status,
          JSON.stringify(args.checkpoint),
          Math.max(due, this.now() + 1000),
          scope,
          jobId
        )
        settleJobWait(db, scope, jobId, this.now())
        return this.job(scope, jobId)
      }
      case 'jobs.wait': {
        const state = openJobWait(db, identity, args, this.now(), () =>
          this.requireLease(identity, args.lease)
        )
        return { job: this.job(scope, lease.parse(args.lease).jobId), state }
      }
      case 'jobs.signal':
        if (identity.checks && jobSignalParams.parse(args).signal.name === CHECK_SIGNAL.name) {
          throw new Error('scope_denied')
        }
        return {
          state: depositJobSignal(db, identity, args, this.now(), operationDigest(args.payload))
        }
      case 'checkWaits.open': {
        const { lease: held } = z.object({ request: z.object({ lease }) }).parse(args).request
        const opened = openCheckWait(db, identity, args, this.now(), () =>
          this.requireLease(identity, held)
        )
        return { ...opened, job: this.job(scope, held.jobId) }
      }
      case 'checks.control':
        return controlCheckTask(db, identity, args, this.now())
      case 'checks.status':
        return checkWaitStatus(db, identity, args)
      case 'checkWaits.due':
        return dueCheckWaits(db, identity, this.now())
      case 'checkWaits.observe':
        observeCheckRun(db, identity, args, this.now())
        return null
      case 'checkWaits.deliver':
        return deliverCheckWait(db, identity, args, this.now(), operationDigest)
      case 'jobs.cancel': {
        const jobId = z.uuid().parse(args.jobId)
        db.prepare(
          "UPDATE jobs SET state='cancelled',token=NULL WHERE scope=? AND id=? AND state NOT IN ('done','cancelled')"
        ).run(scope, jobId)
        settleJobWait(db, scope, jobId, this.now(), true)
        return this.job(scope, jobId)
      }
      case 'children.fold':
        return foldSavedChildTasks(db, identity, args, this.now())
      case 'children.attempt':
        return childAttemptFor(db, identity, args)
      case 'children.holders':
        return childWorkspaceHolders(db, args)
      case 'delivered':
        return Boolean(this.receipt(scope, 'session.completed', id()))
      case 'acknowledge':
        db.prepare(
          "INSERT OR IGNORE INTO receipts VALUES(?,'session.completed',?,?,'applied',NULL,NULL)"
        ).run(scope, id(), operationDigest(id()))
        return null
      case 'owned':
        return Boolean(
          db
            .prepare(
              "SELECT operation FROM receipts WHERE scope=? AND kind='agents.start' AND status='applied' AND json_extract(result,'$.session')=?"
            )
            .get(scope, workflowKey.parse(args.session))
        )
      case 'authorize': {
        const data = action.parse(args)
        const job = this.job(scope, this.requireLease(identity, data.lease))
        return authorizeJobEffect(db, scope, data, job, identity.launchLimit)
      }
      case 'complete': {
        const data = action.extend({ result: z.json() }).parse(args)
        settleJobEffect(db, scope, data, { status: 'applied', result: data.result })
        return data.result
      }
      case 'fail':
        settleJobEffect(db, scope, action.parse(args), { status: 'failed' })
        return null
      default:
        throw new Error('unsupported_contract')
    }
  }
}
