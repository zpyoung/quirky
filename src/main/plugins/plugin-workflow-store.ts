import type { PluginManifest } from '../../shared/plugins/plugin-manifest'
import { applyRecordSchema, checkRecordQuota } from './plugin-record-schema'
import { randomUUID, createHash } from 'node:crypto'
import { z } from 'zod'
import {
  jobSchema,
  lease,
  proposalSchema,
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
  codeRevision: string
  generation: string
  launchLimit: number
  guard: Int32Array
  range?: PluginManifest['dataSchema']
  schema: number
  handlers: { id: string; version: number }[]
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
const claim = z.strictObject({ job: jobSchema, lease })
export type ClaimedJob = z.infer<typeof claim>
export const jobClaim = claim.nullable()
const operation = z.strictObject({ operationId: workflowKey, digest: z.string().length(64) })
const action = operation.extend({ kind: z.enum(['agents.start', 'agents.message']), lease })
export class PluginWorkflowStore {
  private readonly database: ScopedSqliteDatabase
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
    return this.database.connection()
  }
  close() {
    this.database.close()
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
        if (db.prepare('SELECT 1 FROM owners WHERE scope=? AND plugin=?').get(scope, pluginKey)) {
          db.prepare('DELETE FROM records WHERE scope=?').run(scope)
          db.prepare('DELETE FROM jobs WHERE scope=?').run(scope)
          db.prepare('DELETE FROM migrations WHERE scope=?').run(scope)
          // Keep deduplication receipts. Never re-issue a launch or an Issue
          // write just because its associated feature data was deleted.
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
  private proposal(scope: string, id: string) {
    const row = this.receipt(scope, 'issue', id)
    if (row?.status === 'purged') {
      return null
    }
    return row
      ? proposalSchema.parse({
          operationId: id,
          digest: row.digest,
          status: row.status,
          ...z.record(z.string(), z.unknown()).parse(decode(row.payload)),
          reference: row.result
        })
      : null
  }
  private execute(identity: WorkflowIdentity, method: string, raw: unknown): unknown {
    const { scope, generation, handlers, schema } = identity
    const db = this.db
    const spec = workflowMethods.find((s) => s.name === method)
    const request = z.record(z.string(), z.unknown()).parse(raw)
    const args = z
      .record(z.string(), z.unknown())
      .parse(method === 'issues.proposeChange' ? request : spec ? spec.params.parse(raw) : raw)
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
        db.prepare(
          "UPDATE jobs SET state=CASE WHEN attempts>=5 THEN 'paused' ELSE 'queued' END,token=NULL WHERE scope=? AND state='running' AND (expires<=? OR generation<>?)"
        ).run(scope, now, generation)
        for (const row of db
          .prepare(
            "SELECT id,handler,version FROM jobs WHERE scope=? AND state='queued' AND due<=? ORDER BY due,id LIMIT 100"
          )
          .all(scope, now)) {
          const jobId = z.uuid().parse(row.id)
          if (!handlers.some((h) => h.id === row.handler && h.version === row.version)) {
            db.prepare("UPDATE jobs SET state='paused' WHERE scope=? AND id=?").run(scope, jobId)
            continue
          }
          const token = randomUUID()
          db.prepare(
            "UPDATE jobs SET state='running',generation=?,token=?,expires=?,attempts=attempts+1 WHERE scope=? AND id=?"
          ).run(generation, token, now + 60000, scope, jobId)
          return { job: this.job(scope, jobId), lease: { jobId, token } }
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
        return this.job(scope, jobId)
      }
      case 'jobs.cancel': {
        const jobId = z.uuid().parse(args.jobId)
        db.prepare(
          "UPDATE jobs SET state='cancelled',token=NULL WHERE scope=? AND id=? AND state NOT IN ('done','cancelled')"
        ).run(scope, jobId)
        return this.job(scope, jobId)
      }
      case 'issues.proposeChange': {
        this.requireLease(identity, args.lease)
        if (this.receipt(scope, 'issue', id())?.status === 'purged') {
          throw new Error('revision_conflict')
        }
        const prior = this.proposal(scope, id())
        if (prior) {
          if (operationDigest(prior.draft) !== operationDigest(args.draft)) {
            throw new Error('revision_conflict')
          }
          return prior
        }
        const payload = {
          draft: args.draft,
          actor: 'desktop-owner',
          contract: 'issues.create@1',
          pluginKey: identity.pluginKey,
          projectId: identity.projectId,
          codeRevision: identity.codeRevision,
          workspace: args.workspace,
          projectKeys: args.projectKeys,
          baseRevision: args.baseRevision,
          expiresAt: this.now() + 86400000
        }
        const digest = operationDigest([scope, id(), payload])
        db.prepare("INSERT OR IGNORE INTO receipts VALUES(?,'issue',?,?,'pending',?,NULL)").run(
          scope,
          id(),
          digest,
          JSON.stringify(payload)
        )
        return this.proposal(scope, id())
      }
      case 'issues.proposal':
        return this.proposal(scope, id())
      case 'proposals':
        return db
          .prepare(
            "SELECT operation FROM receipts WHERE scope=? AND kind='issue' AND status<>'purged' ORDER BY rowid DESC LIMIT 50"
          )
          .all(scope)
          .map((r) => this.proposal(scope, workflowKey.parse(r.operation)))
      case 'decide': {
        const { operationId, digest, approve } = operation
          .extend({ approve: z.boolean() })
          .parse(args)
        const prior = this.proposal(scope, operationId)
        if (!prior || prior.digest !== digest || prior.status !== 'pending') {
          throw new Error('revision_conflict')
        }
        if (
          approve &&
          (prior.expiresAt <= this.now() ||
            prior.codeRevision !== identity.codeRevision ||
            prior.projectId !== identity.projectId ||
            prior.pluginKey !== identity.pluginKey)
        ) {
          throw new Error('approval_expired')
        }
        const changes = db
          .prepare(
            "UPDATE receipts SET status=? WHERE scope=? AND kind='issue' AND operation=? AND digest=? AND status='pending'"
          )
          .run(approve ? 'uncertain' : 'refused', scope, operationId, digest).changes
        if (!changes) {
          throw new Error('revision_conflict')
        }
        return this.proposal(scope, operationId)
      }
      case 'settle': {
        const data = operation.extend({ reference: workflowKey }).parse(args)
        db.prepare(
          "UPDATE receipts SET status='applied',result=? WHERE scope=? AND kind='issue' AND operation=? AND digest=? AND status='uncertain'"
        ).run(data.reference, scope, data.operationId, data.digest)
        return this.proposal(scope, id())
      }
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
        this.requireLease(identity, data.lease)
        const prior = this.receipt(scope, data.kind, id())
        if (prior) {
          if (prior.digest !== data.digest) {
            throw new Error('revision_conflict')
          }
          if (prior.status !== 'applied') {
            throw new Error('outcome_unknown')
          }
          return decode(prior.result)
        }
        if (data.kind === 'agents.start') {
          const count = db
            .prepare("SELECT count(*) AS n FROM receipts WHERE scope=? AND kind='agents.start'")
            .get(scope)
          if (Number(count?.n) >= identity.launchLimit) {
            throw new Error('quota_exceeded')
          }
        }
        db.prepare("INSERT INTO receipts VALUES(?,?,?,?,'uncertain',NULL,NULL)").run(
          scope,
          data.kind,
          id(),
          data.digest
        )
        return null
      }
      case 'complete': {
        const data = action.extend({ result: z.json() }).parse(args)
        this.requireLease(identity, data.lease)
        db.prepare(
          "UPDATE receipts SET status='applied',result=? WHERE scope=? AND kind=? AND operation=? AND digest=? AND status='uncertain'"
        ).run(JSON.stringify(data.result), scope, data.kind, id(), data.digest)
        return data.result
      }
      default:
        throw new Error('unsupported_contract')
    }
  }
}
