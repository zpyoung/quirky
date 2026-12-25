import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import SqliteDatabase from '../sqlite/sync-database'
import { pluginManifestSchema } from '../../shared/plugins/plugin-manifest'
import { authorizeSource } from './plugin-source-identity'
import { workflowIdentity } from './plugin-workflow-identity'
import {
  jobClaim,
  operationDigest,
  PluginWorkflowStore,
  type WorkflowIdentity
} from './plugin-workflow-store'

const PROJECT = 'project:service'
const DAY = 86_400_000

const manifest = pluginManifestSchema.parse({
  manifestVersion: 1,
  id: 'waits',
  publisher: 'lab',
  name: 'Waits',
  version: '1.0.0',
  engines: { quirky: '>=1.0.0' },
  pluginApi: 2,
  main: 'worker.mjs',
  requires: { commands: 1, jobs: 1, 'jobs.waits': 1, projects: 1 },
  capabilities: [{ kind: 'jobs:own' }, { kind: 'projects:read' }],
  contributes: {
    commands: [{ id: 'resume', title: 'Resume' }],
    jobs: [{ id: 'resume', version: 1, command: 'resume' }]
  }
})

function identity(projects = [PROJECT], pluginKey = 'lab.waits'): WorkflowIdentity {
  const plugin = authorizeSource(
    {
      pluginKey,
      manifest,
      rootDir: '/plugin',
      isDev: false,
      contentHash: null,
      consentFingerprint: ''
    },
    '/origin',
    { projectGrants: { [pluginKey]: projects } }
  )
  if ('error' in plugin || !plugin.projectId) {
    throw new Error('Expected an authorized plugin')
  }
  return workflowIdentity(plugin, plugin.projectId, randomUUID())
}

let now = 1_000_000
let directory = ''
let store: PluginWorkflowStore

beforeEach(() => {
  now = 1_000_000
  directory = mkdtempSync(join(tmpdir(), 'quirky-job-waits-'))
  store = new PluginWorkflowStore(directory, undefined, () => now)
})
afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

const key = (overrides = {}) => ({
  projectKey: PROJECT,
  operationId: 'op',
  occurrence: 'done',
  attempt: 1,
  ...overrides
})
const signal = (overrides = {}) => ({
  ...key(),
  signal: { name: 'result', version: 1 },
  payload: { ok: true },
  ...overrides
})

function claim(who: WorkflowIdentity) {
  return jobClaim.parse(store.run(who, 'claim', {}))
}
function claimed(who: WorkflowIdentity) {
  const next = claim(who)
  if (!next) {
    throw new Error('Expected a claimed job')
  }
  return next
}
function start(who: WorkflowIdentity, operationId = 'op') {
  store.run(who, 'jobs.enqueue', {
    handler: 'resume',
    version: 1,
    operationId,
    checkpoint: null,
    dueAt: 0
  })
  return claimed(who)
}
function wait(who: WorkflowIdentity, lease: unknown, overrides = {}) {
  return store.run(who, 'jobs.wait', {
    lease,
    checkpoint: { step: 'waiting' },
    wait: { ...key(), signal: { name: 'result', version: 1 }, ...overrides }
  })
}
function send(who: WorkflowIdentity, overrides = {}) {
  return store.run(who, 'jobs.signal', signal(overrides))
}
function finish(who: WorkflowIdentity, lease: unknown) {
  store.run(who, 'jobs.checkpoint', { lease, checkpoint: null, status: 'done' })
}
/** Claims and finishes until nothing is left; returns the wakes handed out. */
function drain(who: WorkflowIdentity) {
  const wakes: unknown[] = []
  for (let next = claim(who); next; next = claim(who)) {
    wakes.push(next.wake)
    finish(who, next.lease)
  }
  return wakes
}
function rows(table: 'job_waits' | 'job_signals') {
  const db = new SqliteDatabase(join(directory, 'plugins-data', 'workflows.sqlite'))
  const found = db.prepare(`SELECT * FROM ${table}`).all()
  db.close()
  return found
}

type Order = (who: WorkflowIdentity, lease: unknown) => void

const ONE_WAKE: [string, Order][] = [
  [
    'before registration',
    (who, lease) => {
      send(who)
      expect(wait(who, lease)).toMatchObject({ state: 'woken' })
    }
  ],
  [
    'while parked, then repeated',
    (who, lease) => {
      wait(who, lease)
      expect(send(who)).toEqual({ state: 'woken' })
      expect(send(who)).toEqual({ state: 'woken' })
    }
  ],
  [
    'before registration, then repeated',
    (who, lease) => {
      expect(send(who)).toEqual({ state: 'stored' })
      expect(send(who)).toEqual({ state: 'stored' })
      wait(who, lease)
    }
  ],
  [
    'with a conflicting second payload',
    (who, lease) => {
      wait(who, lease)
      send(who)
      expect(() => send(who, { payload: { ok: false } })).toThrow('revision_conflict')
    }
  ],
  [
    'after a mismatched one',
    (who, lease) => {
      wait(who, lease)
      expect(() => send(who, { signal: { name: 'result', version: 2 } })).toThrow(
        'unsupported_schema'
      )
      expect(() => send(who, { signal: { name: 'other', version: 1 } })).toThrow(
        'unsupported_schema'
      )
      expect(claim(who)).toBeNull()
      send(who)
    }
  ],
  [
    'before the deadline, with the tick after it',
    (who, lease) => {
      wait(who, lease, { deadline: now + 100 })
      send(who)
      now += 1_000
    }
  ]
]

it.each(ONE_WAKE)('wakes once for a signal delivered %s', (_name, order) => {
  const who = identity()
  order(who, start(who).lease)
  expect(drain(who)).toEqual([
    {
      kind: 'signal',
      key: key(),
      signal: { name: 'result', version: 1 },
      payload: { ok: true },
      receivedAt: expect.any(Number)
    }
  ])
  expect(send(who)).toEqual({ state: 'woken' })
  expect(claim(who)).toBeNull()
})

it('times out once when the signal arrives at or after the deadline', () => {
  const who = identity()
  const deadline = now + 50
  wait(who, start(who).lease, { deadline })
  now = deadline
  expect(send(who)).toEqual({ state: 'closed' })
  expect(drain(who)).toEqual([{ kind: 'timeout', key: key(), deadline }])
  expect(send(who)).toEqual({ state: 'closed' })
  expect(claim(who)).toBeNull()
})

it('does not take a stored signal received after the deadline of a later registration', () => {
  const who = identity()
  const first = start(who)
  const deadline = now
  now += 10
  send(who)
  expect(wait(who, first.lease, { deadline })).toMatchObject({ state: 'waiting' })
  const timedOut = claimed(who)
  expect(timedOut.wake).toEqual({ kind: 'timeout', key: key(), deadline })
  expect(send(who)).toEqual({ state: 'closed' })
  finish(who, timedOut.lease)
  expect(send(who)).toEqual({ state: 'closed' })
})

it('holds no lease and counts no attempt while parked', () => {
  const who = identity()
  const first = start(who)
  expect(wait(who, first.lease)).toMatchObject({
    state: 'waiting',
    job: { status: 'paused', attempts: 0, checkpoint: { step: 'waiting' } }
  })
  now += 10 * DAY
  expect(claim(who)).toBeNull()
  expect(() => store.run(who, 'jobs.verify', { lease: first.lease })).toThrow('stale_lease')
  // A lost reply: the retry has no lease left, and the claim loop delivers any wake.
  expect(() => wait(who, first.lease)).toThrow('stale_lease')
})

it('redelivers an unacknowledged wake under a new lease, and never a second one', () => {
  const who = identity()
  const deadline = now + 50
  wait(who, start(who).lease, { deadline })
  send(who)
  const first = claimed(who)
  expect(claim(who)).toBeNull()
  now += 60_001
  const later = identity()
  const second = claimed(later)
  expect(second.wake).toEqual(first.wake)
  expect(send(later)).toEqual({ state: 'woken' })
  expect(() => wait(later, second.lease)).toThrow('occurrence_closed')
  finish(later, second.lease)
  now += DAY
  expect(drain(identity())).toEqual([])
})

it('closes a cancelled wait, so a late signal wakes nothing', () => {
  const who = identity()
  const first = start(who)
  wait(who, first.lease)
  store.run(who, 'jobs.cancel', { jobId: first.job.jobId })
  expect(send(who)).toEqual({ state: 'closed' })
  expect(claim(who)).toBeNull()
})

it('lets no stale or foreign signal wake a wait', () => {
  const who = identity([PROJECT, 'folder:notes'])
  send(who, { occurrence: 'expired', expiresAt: now + 1 })
  now += 2
  expect(wait(who, start(who).lease, { occurrence: 'expired' })).toMatchObject({ state: 'waiting' })
  wait(who, start(who, 'second').lease, { operationId: 'second', attempt: 2 })
  expect(send(who, { operationId: 'second', attempt: 1 })).toEqual({ state: 'stored' })
  expect(send(who, { projectKey: 'folder:notes' })).toEqual({ state: 'stored' })
  expect(() => send(who, { projectKey: 'project:other' })).toThrow('scope_denied')
  const manual = start(who, 'manual')
  store.run(who, 'jobs.checkpoint', { lease: manual.lease, checkpoint: 1, status: 'paused' })
  expect(send(who, { operationId: 'manual' })).toEqual({ state: 'stored' })
  const elsewhere = new PluginWorkflowStore(':memory:', undefined, () => now)
  expect(elsewhere.run(who, 'jobs.signal', signal({ occurrence: 'expired' }))).toEqual({
    state: 'stored'
  })
  elsewhere.close()
  expect(claim(who)).toBeNull()
})

it('keeps another plugin from waking or reading a wait on the same key', () => {
  const who = identity()
  const other = identity([PROJECT], 'lab.other')
  wait(who, start(who).lease)
  expect(send(other, { payload: { from: 'other' } })).toEqual({ state: 'stored' })
  expect(claim(who)).toBeNull()
  expect(send(who)).toEqual({ state: 'woken' })
  expect(drain(who)).toEqual([expect.objectContaining({ payload: { ok: true } })])
  expect(claim(other)).toBeNull()
})

it('refuses a bad expiry, an oversize payload and a second job on a live occurrence', () => {
  const who = identity()
  expect(() => send(who, { expiresAt: now })).toThrow('invalid_expiry')
  expect(() => send(who, { expiresAt: now + 30 * DAY + 1 })).toThrow('invalid_expiry')
  expect(() => send(who, { payload: { text: 'x'.repeat(65_536) } })).toThrow('payload_too_large')
  wait(who, start(who).lease)
  expect(() => wait(who, start(who, 'other').lease)).toThrow('revision_conflict')
})

it('moves an occurrence to the job registered after a grant change, and wakes it once', () => {
  const before = identity()
  wait(before, start(before).lease)
  const after = identity([PROJECT, 'project:web'])
  expect(claim(after)).toBeNull()
  expect(send(after)).toEqual({ state: 'stored' })
  expect(wait(after, start(after).lease)).toMatchObject({ state: 'woken' })
  expect(drain(after)).toEqual([expect.objectContaining({ kind: 'signal' })])
  expect(drain(identity())).toEqual([])
  expect(() => send(identity(['project:web']))).toThrow('scope_denied')
})

it.each([
  ['without a deadline', undefined],
  ['with a deadline that passed meanwhile', 5_000]
])('wakes a restored grant set for a signal sent meanwhile, %s', (_name, within) => {
  const before = identity()
  const deadline = within && now + within
  wait(before, start(before).lease, { deadline })
  const changed = identity([PROJECT, 'project:web'])
  expect(send(changed)).toEqual({ state: 'stored' })
  now += 10_000
  expect(claim(changed)).toBeNull()
  expect(drain(identity())).toEqual([expect.objectContaining({ kind: 'signal' })])
  expect(send(identity())).toEqual({ state: 'woken' })
})

it('drops a mismatched signal sent during a grant change, so the right one can follow', () => {
  const before = identity()
  wait(before, start(before).lease)
  send(identity([PROJECT, 'project:web']), { signal: { name: 'result', version: 2 } })
  const restored = identity()
  expect(claim(restored)).toBeNull()
  expect(send(restored)).toEqual({ state: 'woken' })
})

it('lets an activation job register again after another grant set took its wait', () => {
  const activation = `activate:${operationDigest(['resume', 1])}`
  const before = identity()
  wait(before, start(before, activation).lease)
  const changed = identity([PROJECT, 'project:web'])
  wait(changed, start(changed, activation).lease)
  const restored = identity()
  const again = start(restored, activation)
  expect(wait(restored, again.lease)).toMatchObject({ state: 'waiting' })
  expect(send(restored)).toEqual({ state: 'woken' })
  expect(drain(restored)).toHaveLength(1)
})

it('carries a delivered timeout to the job that takes over, without reopening it', () => {
  const before = identity()
  const deadline = now + 10
  wait(before, start(before).lease, { deadline })
  now += 20
  expect(claimed(before).wake).toMatchObject({ kind: 'timeout' })
  const after = identity([PROJECT, 'project:web'])
  expect(send(after)).toEqual({ state: 'closed' })
  expect(wait(after, start(after).lease)).toMatchObject({
    state: 'woken',
    job: { status: 'queued' }
  })
  expect(drain(after)).toEqual([{ kind: 'timeout', key: key(), deadline }])
  expect(send(after)).toEqual({ state: 'closed' })
})

it('lets a woken job wait for its next occurrence', () => {
  const who = identity()
  wait(who, start(who).lease)
  send(who)
  expect(wait(who, claimed(who).lease, { occurrence: 'next' })).toMatchObject({ state: 'waiting' })
  send(who, { occurrence: 'next' })
  expect(drain(who)).toEqual([expect.objectContaining({ key: key({ occurrence: 'next' }) })])
  expect(send(who)).toEqual({ state: 'woken' })
})

it('closes the wait of a job that an older host cancelled', () => {
  const who = identity()
  wait(who, start(who).lease)
  const older = new SqliteDatabase(join(directory, 'plugins-data', 'workflows.sqlite'))
  older.exec("UPDATE jobs SET state='cancelled',token=NULL")
  older.close()
  expect(claim(who)).toBeNull()
  expect(rows('job_waits')).toEqual([
    expect.objectContaining({ state: 'closed', outcome: 'cancelled' })
  ])
  expect(send(who)).toEqual({ state: 'closed' })
})

it('discards an early signal of another type when the wait registers', () => {
  const who = identity()
  send(who, { signal: { name: 'result', version: 2 } })
  expect(wait(who, start(who).lease)).toMatchObject({ state: 'waiting' })
  expect(rows('job_signals')).toEqual([])
  expect(send(who)).toEqual({ state: 'woken' })
})

it('refuses a checkpoint that would not fit a claim beside its wake', () => {
  const who = identity()
  const first = start(who)
  expect(() =>
    store.run(who, 'jobs.wait', {
      lease: first.lease,
      checkpoint: 'x'.repeat(896 * 1024),
      wait: { ...key(), signal: { name: 'result', version: 1 } }
    })
  ).toThrow('payload_too_large')
  expect(() => store.run(who, 'jobs.verify', { lease: first.lease })).not.toThrow()
  expect(rows('job_waits')).toEqual([])
})

it('never fires early or twice when the clock jumps', () => {
  const who = identity()
  const deadline = now + 100
  wait(who, start(who).lease, { deadline })
  now = deadline - DAY
  expect(claim(who)).toBeNull()
  now = deadline + DAY
  expect(drain(who)).toEqual([expect.objectContaining({ kind: 'timeout' })])
  now = deadline - DAY
  expect(drain(who)).toEqual([])
  now = deadline + 2 * DAY
  expect(drain(who)).toEqual([])
})

it('hands out a woken job at once after the clock moves back', () => {
  const who = identity()
  wait(who, start(who).lease)
  send(who)
  now -= DAY
  expect(claimed(who).wake).toMatchObject({ kind: 'signal' })
})

it('keeps a signal stored before the wait when the clock moves back between them', () => {
  const who = identity()
  const first = start(who)
  send(who)
  now -= 60_000
  expect(wait(who, first.lease, { deadline: now + 30_000 })).toMatchObject({ state: 'woken' })
  expect(drain(who)).toEqual([expect.objectContaining({ kind: 'signal' })])
})

it('keeps a signal sent during a grant change when the clock then moves back', () => {
  const before = identity()
  const registered = now
  wait(before, start(before).lease, { deadline: registered + 30_000 })
  now += 100_000
  send(identity([PROJECT, 'project:web']))
  now = registered
  expect(drain(identity())).toEqual([expect.objectContaining({ kind: 'signal' })])
})

it('leaves a woken job queued until its handler version returns', () => {
  const who = identity()
  wait(who, start(who).lease, { deadline: now + 1 })
  now += 2
  expect(claim({ ...who, handlers: [] })).toBeNull()
  expect(claimed(who).wake).toMatchObject({ kind: 'timeout' })
})

describe('limits and retention', () => {
  it('drops an unmatched signal after 7 days and a settled wait after 30', () => {
    const who = identity()
    send(who, { occurrence: 'unmatched' })
    const first = start(who)
    wait(who, first.lease)
    send(who)
    finish(who, claimed(who).lease)
    expect(rows('job_signals')).toContainEqual(
      expect.objectContaining({ occurrence: 'done', payload: null })
    )
    now += 7 * DAY
    claim(who)
    expect(rows('job_signals')).toEqual([expect.objectContaining({ occurrence: 'done' })])
    now += 23 * DAY
    claim(who)
    expect(rows('job_signals')).toEqual([])
    expect(rows('job_waits')).toEqual([])
  })

  it('forgets the settled waits of a job that is still alive', () => {
    const who = identity()
    let lease = start(who).lease
    for (let index = 0; index < 3; index += 1) {
      wait(who, lease, { occurrence: `o${index}`, deadline: now + 1 })
      now += 20 * DAY
      lease = claimed(who).lease
    }
    now += 61_000
    claim(who)
    expect(rows('job_waits')).toEqual([
      expect.objectContaining({ occurrence: 'o1', state: 'closed' }),
      expect.objectContaining({ occurrence: 'o2', state: 'woken' })
    ])
  })

  it('keeps a signal behind a woken wait past its expiry', () => {
    const who = identity()
    wait(who, start(who).lease)
    send(who, { expiresAt: now + 1 })
    now += 40 * DAY
    expect(claimed(who).wake).toMatchObject({ kind: 'signal', payload: { ok: true } })
  })

  it('refuses the 1,001st unread signal and drops none', () => {
    const who = identity()
    for (let index = 0; index < 1000; index += 1) {
      send(who, { occurrence: `o${index}` })
    }
    expect(() => send(who, { occurrence: 'one-more' })).toThrow('quota_exceeded')
    expect(rows('job_signals')).toHaveLength(1000)
  })

  it('refuses the 1,001st live wait and keeps its job running', () => {
    const who = identity()
    for (let index = 0; index < 1000; index += 1) {
      wait(who, start(who, `op${index}`).lease, { operationId: `op${index}` })
    }
    const extra = start(who, 'extra')
    expect(() => wait(who, extra.lease, { operationId: 'extra' })).toThrow('quota_exceeded')
    expect(() => store.run(who, 'jobs.verify', { lease: extra.lease })).not.toThrow()
  }, 30_000)

  it('lets a job parked under earlier grants be enqueued again after a purge', () => {
    const before = identity()
    wait(before, start(before).lease)
    store.run(identity([PROJECT, 'project:web']), 'purge', {})
    const restored = identity()
    expect(start(restored).job.attempts).toBe(1)
  })

  it('clears both tables when the plugin data is purged', () => {
    const who = identity()
    wait(who, start(who).lease)
    send(who, { occurrence: 'unmatched' })
    store.run(who, 'purge', {})
    expect([rows('job_waits'), rows('job_signals')]).toEqual([[], []])
  })
})

it('leaves a queued v1 job and the v1 tables usable by an older host', () => {
  const path = join(directory, 'plugins-data')
  const who = identity()
  // The tables as the previous release creates them, with its positional INSERT.
  mkdirSync(path, { recursive: true })
  const old = new SqliteDatabase(join(path, 'workflows.sqlite'))
  old.exec(`
    CREATE TABLE owners(scope TEXT PRIMARY KEY,plugin TEXT NOT NULL);
    CREATE TABLE records(scope TEXT, collection TEXT,id TEXT,revision INTEGER,schema INTEGER,value TEXT,PRIMARY KEY(scope,collection,id));
    CREATE TABLE jobs(scope TEXT,id TEXT,operation TEXT,digest TEXT,handler TEXT,version INTEGER,state TEXT,due INTEGER,attempts INTEGER,checkpoint TEXT,token TEXT,generation TEXT,expires INTEGER,PRIMARY KEY(scope,id),UNIQUE(scope,operation));
    CREATE INDEX due ON jobs(scope,state,due);
    CREATE TABLE receipts(scope TEXT,kind TEXT,operation TEXT,digest TEXT,status TEXT,payload TEXT,result TEXT,PRIMARY KEY(scope,kind,operation));
    CREATE TABLE migrations(scope TEXT,version INTEGER,checksum TEXT,PRIMARY KEY(scope,version));
    PRAGMA user_version=1;
  `)
  const insert = (id: string) =>
    old
      .prepare("INSERT INTO jobs VALUES(?,?,?,?,?,?,'queued',?,0,?,NULL,NULL,NULL)")
      .run(who.scope, id, id, 'digest', 'resume', 1, 0, 'null')
  insert(randomUUID())
  store = new PluginWorkflowStore(directory, undefined, () => now)
  expect(Object.keys(claimed(who))).toEqual(['job', 'lease'])
  expect(() => insert(randomUUID())).not.toThrow()
  expect(old.pragma('user_version', { simple: true })).toBe(1)
  old.close()
})
