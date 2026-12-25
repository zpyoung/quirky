import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { jobSchema } from '../../shared/plugins/plugin-workflows'
import SqliteDatabase from '../sqlite/sync-database'
import {
  PluginWorkflowStore,
  jobClaim,
  operationDigest,
  type WorkflowIdentity
} from './plugin-workflow-store'

function identity(scope = 'project-a'): WorkflowIdentity {
  const guard = new Int32Array(new SharedArrayBuffer(4))
  Atomics.store(guard, 0, 1)
  return {
    scope,
    pluginKey: 'lab.example',
    projectId: scope,
    generation: randomUUID(),
    launchLimit: 1,
    guard,
    schema: 1,
    handlers: [{ id: 'review', version: 1 }]
  }
}
it('rolls back all writes on revision, scope, quota and revocation failures', () => {
  const db = new PluginWorkflowStore(':memory:', 64)
  const owner = identity()
  const key = { id: 'a', collection: 'tasks' }
  const write = { ...key, expectedRevision: 0, schema: 1, value: 'hello' }
  const run = (writes: unknown[]) => db.run(owner, 'records.commit', { writes })
  try {
    expect(run([write])).toEqual({ revisions: [1] })
    expect(db.run(identity('other'), 'records.get', key)).toBeNull()
    expect(() => run([{ ...write, id: 'b' }, write])).toThrow('revision_conflict')
    expect(db.run(owner, 'records.get', { ...key, id: 'b' })).toBeNull()
    expect(() => run([{ ...write, expectedRevision: 1, value: 'x'.repeat(65) }])).toThrow(
      'quota_exceeded'
    )
    expect(db.run(owner, 'records.get', key)).toMatchObject({ revision: 1, value: 'hello' })
    db.run(identity('other'), 'records.commit', { writes: [write] })
    db.run(owner, 'purge', {})
    expect(db.run(owner, 'records.get', key)).toBeNull()
    expect(db.run(identity('other'), 'records.get', key)).toMatchObject({ revision: 1 })
    Atomics.store(owner.guard, 0, 0)
    expect(() => run([{ ...write, id: 'c' }])).toThrow('stale_generation')
  } finally {
    db.close()
  }
})
it('fences a late checkpoint and never dispatches an uncertain launch twice across restart', ({
  onTestFinished
}) => {
  const directory = mkdtempSync(join(tmpdir(), 'plugin-job-'))
  let db = new PluginWorkflowStore(directory)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const first = identity()
  const input = {
    handler: 'review',
    version: 1,
    dueAt: 1,
    operationId: 'event',
    checkpoint: { step: 1 }
  }
  const created = jobSchema.parse(db.run(first, 'jobs.enqueue', input))
  expect(db.run(first, 'jobs.enqueue', input)).toEqual(created)
  expect(() => db.run(first, 'jobs.enqueue', { ...input, dueAt: 2 })).toThrow('revision_conflict')
  const initial = jobClaim.parse(db.run(first, 'claim', {}))!
  expect(db.run(first, 'jobs.verify', { lease: initial.lease })).toEqual({
    expiresAt: expect.any(Number)
  })
  const operation = {
    operationId: 'review',
    digest: operationDigest('review'),
    kind: 'agents.start'
  }
  expect(db.run(first, 'authorize', { ...operation, lease: initial.lease })).toBeNull()
  db.close()
  db = new PluginWorkflowStore(directory)
  const second = identity()
  const resumed = jobClaim.parse(db.run(second, 'claim', {}))!
  expect(resumed.job.jobId).toBe(created.jobId)
  expect(() => db.run(second, 'jobs.verify', { lease: initial.lease })).toThrow('stale_lease')
  expect(resumed.lease.token).not.toBe(initial.lease.token)
  expect(() =>
    db.run(first, 'jobs.checkpoint', { lease: initial.lease, checkpoint: {}, status: 'done' })
  ).toThrow('stale_lease')
  expect(() => db.run(second, 'authorize', { ...operation, lease: resumed.lease })).toThrow(
    'outcome_unknown'
  )
})

it.each(['paused', 'running'])(
  'restarts an activation job left %s after five command timeouts only in a new generation',
  (state) => {
    let now = 1000
    const db = new PluginWorkflowStore(':memory:', 1024, () => now)
    try {
      const first = identity()
      const input = {
        handler: 'review',
        version: 1,
        dueAt: 0,
        operationId: `activate:${operationDigest(['review', 1])}`,
        checkpoint: null
      }
      const created = jobSchema.parse(db.run(first, 'jobs.enqueue', input))
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect(jobClaim.parse(db.run(first, 'claim', {}))?.job.jobId).toBe(created.jobId)
        now += 60_001
      }
      if (state === 'paused') {
        expect(db.run(first, 'claim', {})).toBeNull()
      }
      expect(db.run(first, 'jobs.enqueue', input)).toMatchObject({ status: state, attempts: 5 })
      const restarted = { ...first, generation: randomUUID() }
      expect(db.run(restarted, 'jobs.enqueue', input)).toMatchObject({
        jobId: created.jobId,
        status: 'queued',
        attempts: 0
      })
      const resumed = jobClaim.parse(db.run(restarted, 'claim', {}))
      expect(resumed?.job.jobId).toBe(created.jobId)
      expect(resumed?.job.attempts).toBe(1)
      if (!resumed) {
        throw new Error('Expected the background job to start again after a restart')
      }
      db.run(restarted, 'jobs.checkpoint', {
        lease: resumed.lease,
        checkpoint: {},
        status: 'paused'
      })
      expect(
        db.run({ ...restarted, generation: randomUUID() }, 'jobs.enqueue', input)
      ).toMatchObject({ status: 'paused', attempts: 0 })
    } finally {
      db.close()
    }
  }
)

it('migrates records once, refuses a changed checksum and checks the whole plugin quota', () => {
  const db = new PluginWorkflowStore(':memory:', 80)
  try {
    const first = identity()
    const key = { collection: 'tasks', id: 'a' }
    const write = { ...key, expectedRevision: 0, schema: 1, value: { task: 'a' } }
    db.run(first, 'records.commit', { writes: [write] })
    const addition = { version: 2, collection: 'tasks', field: 'done', value: false }
    const range = { min: 1, max: 2, write: 2, additions: [addition] }
    const second = { ...first, schema: 2, range }
    db.run(second, 'migrate', {})
    db.run(second, 'migrate', {})
    expect(db.run(second, 'records.get', key)).toMatchObject({
      value: { task: 'a', done: false },
      revision: 2
    })
    expect(() =>
      db.run(
        { ...second, range: { ...range, additions: [{ ...addition, value: true }] } },
        'migrate',
        {}
      )
    ).toThrow('migration_conflict')
    expect(() => db.run(first, 'migrate', {})).toThrow('unsupported_schema')
    expect(() =>
      db.run(identity('other'), 'records.commit', { writes: [{ ...write, value: 'x'.repeat(54) }] })
    ).toThrow('quota_exceeded')
  } finally {
    db.close()
  }
})

function startedJob(db: PluginWorkflowStore, owner: WorkflowIdentity) {
  db.run(owner, 'jobs.enqueue', {
    handler: 'review',
    version: 1,
    dueAt: 1,
    operationId: 'job',
    checkpoint: null
  })
  return jobClaim.parse(db.run(owner, 'claim', {}))!.lease
}
const agentStart = (operationId: string) => ({
  kind: 'agents.start',
  operationId,
  digest: operationDigest(operationId)
})

it('keeps the result of an effect that outlived its lease, without letting the old job move on', () => {
  let now = 1000
  const db = new PluginWorkflowStore(':memory:', 1024, () => now)
  try {
    const owner = identity()
    const lease = startedJob(db, owner)
    const start = { ...agentStart('review'), lease }
    expect(db.run(owner, 'authorize', start)).toBeNull()
    now += 60_001
    db.run(owner, 'complete', { ...start, result: { session: 'one' } })
    expect(() => db.run(owner, 'jobs.verify', { lease })).toThrow('stale_lease')
    expect(() => db.run(owner, 'authorize', start)).toThrow('stale_lease')
    const next = jobClaim.parse(db.run(owner, 'claim', {}))!.lease
    expect(db.run(owner, 'authorize', { ...start, lease: next })).toEqual({ session: 'one' })
    expect(() =>
      db.run(owner, 'authorize', { ...start, lease: next, digest: operationDigest('changed') })
    ).toThrow('revision_conflict')
  } finally {
    db.close()
  }
})

it('runs a proven-unstarted effect again, and counts only the others against the launch limit', () => {
  const db = new PluginWorkflowStore(':memory:')
  try {
    const owner = identity()
    const lease = startedJob(db, owner)
    const first = { ...agentStart('first'), lease }
    const second = { ...agentStart('second'), lease }
    expect(db.run(owner, 'authorize', first)).toBeNull()
    db.run(owner, 'fail', first)
    expect(db.run(owner, 'authorize', second)).toBeNull()
    expect(() => db.run(owner, 'authorize', first)).toThrow('quota_exceeded')
    db.run(owner, 'fail', second)
    expect(db.run(owner, 'authorize', first)).toBeNull()
    // Running again reopens the receipt, so a second lost answer is not a third run.
    expect(() => db.run(owner, 'authorize', first)).toThrow('outcome_unknown')
  } finally {
    db.close()
  }
})

it('records nothing for a revoked plugin, so its unresolved effect stays unknown', () => {
  const db = new PluginWorkflowStore(':memory:')
  try {
    const owner = identity()
    const start = { ...agentStart('review'), lease: startedJob(db, owner) }
    expect(db.run(owner, 'authorize', start)).toBeNull()
    Atomics.store(owner.guard, 0, 0)
    expect(() => db.run(owner, 'complete', { ...start, result: {} })).toThrow('stale_generation')
    expect(() => db.run(owner, 'fail', start)).toThrow('stale_generation')
    expect(() => db.run(owner, 'authorize', start)).toThrow('stale_generation')
    Atomics.store(owner.guard, 0, 1)
    expect(() => db.run(owner, 'authorize', start)).toThrow('outcome_unknown')
  } finally {
    db.close()
  }
})

it('reads receipts written before identities, and honours a stricter stored policy', ({
  onTestFinished
}) => {
  const directory = mkdtempSync(join(tmpdir(), 'plugin-receipt-'))
  const db = new PluginWorkflowStore(directory)
  const owner = identity()
  owner.launchLimit = 5
  const lease = startedJob(db, owner)
  const done = { ...agentStart('done'), lease }
  const open = { ...agentStart('open'), lease }
  const strict = { ...agentStart('strict'), lease }
  for (const effect of [done, open, strict]) {
    db.run(owner, 'authorize', effect)
  }
  db.run(owner, 'complete', { ...done, result: { session: 'one' } })
  db.run(owner, 'fail', strict)
  const file = new SqliteDatabase(join(directory, 'plugins-data', 'workflows.sqlite'))
  onTestFinished(() => {
    file.close()
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  file.exec("UPDATE receipts SET payload=NULL WHERE operation<>'strict'")
  file.exec(
    "UPDATE receipts SET payload=json_set(payload,'$.policy','never') WHERE operation='strict'"
  )
  expect(db.run(owner, 'authorize', done)).toEqual({ session: 'one' })
  expect(() => db.run(owner, 'authorize', open)).toThrow('outcome_unknown')
  expect(() => db.run(owner, 'authorize', strict)).toThrow('outcome_unknown')
  expect(() => db.run(owner, 'authorize', { ...done, digest: open.digest })).toThrow(
    'revision_conflict'
  )
})
