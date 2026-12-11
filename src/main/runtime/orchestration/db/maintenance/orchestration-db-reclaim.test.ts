import type * as ChildProcessModule from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { readArchivedWorkerOutput } from '../../../rpc/methods/orchestration/worker/worker-archive-read'
import { buildStructuredJournalArchive } from '../../structured-worker-journal-archive'
import { OrchestrationDb } from '../orchestration-db'
import {
  readRunMailboxWakeSnapshot,
  reclaimRunDatabaseOnShutdown
} from './orchestration-mailbox-reader'

type ConversionExit = { code: number | null; signal: NodeJS.Signals | null } | Error
type ArchivedDispatch = { dispatchId: string; resourceId: string; handle: string }
type OwnerCopyFacts = {
  runId: string
  inline: ArchivedDispatch
  old: ArchivedDispatch
  pending: ArchivedDispatch
  content: string
  oldContent: string
}

const workerFixture = vi.hoisted(() => ({
  entry: '',
  exits: [] as Promise<ConversionExit>[]
}))

vi.mock('../../../../worker-thread-entry-path', () => ({
  currentWorkerEntryLayout: () => undefined,
  resolveWorkerThreadEntryPath: () => workerFixture.entry
}))

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof ChildProcessModule>()
  return {
    ...original,
    fork: (...args: Parameters<typeof original.fork>) => {
      const child = original.fork(...args)
      const { promise, resolve: settle } = Promise.withResolvers<ConversionExit>()
      child.once('error', settle)
      child.once('exit', (code, signal) => settle({ code, signal }))
      workerFixture.exits.push(promise)
      return child
    }
  }
})

const INLINE_TEXT = 'Frozen answer: café 雪'
const OLD_TAIL = 'Retained terminal: déjà vu'
const TIMING_TOLERANCE_MS = 750
const RECLAIM_DEADLINE_MS = 500
const CONVERSION_DEADLINE_MS = RECLAIM_DEADLINE_MS + 2_500
let root: string
let hasConcurrentWalResetFix: boolean

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'quirky-orchestration-reclaim-'))
  const sqlite = new Database(':memory:')
  try {
    const version = String(sqlite.prepare('SELECT sqlite_version() AS version').get()?.version)
    const [major = 0, minor = 0, patch = 0] = version.split('.').map(Number)
    hasConcurrentWalResetFix =
      major > 3 || (major === 3 && (minor > 51 || (minor === 51 && patch >= 3)))
  } finally {
    sqlite.close()
  }
  workerFixture.entry = join(root, 'orchestration-sqlite-worker-entry.cjs')
  await build({
    entryPoints: [resolve(__dirname, 'orchestration-sqlite-worker-entry.ts')],
    outfile: workerFixture.entry,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    // Hold only the disposable conversion thread, after the real durable claim and before VACUUM.
    // The real process watchdog and its parent remain free to run.
    banner: {
      js: `{
        const path = require('node:worker_threads').workerData?.convertPath
        const fs = require('node:fs')
        if (path && fs.existsSync(path + '.interrupt')) {
          const prototype = process.getBuiltinModule('node:sqlite').DatabaseSync.prototype
          const exec = prototype.exec
          prototype.exec = function(sql) {
            if (sql === 'PRAGMA auto_vacuum = INCREMENTAL; VACUUM') {
              fs.writeFileSync(path + '.entered', '')
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
            }
            return exec.call(this, sql)
          }
        }
      }`
    }
  })
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

function seedOwner(filename: string, mode: 'incremental' | 'legacy'): OwnerCopyFacts {
  const owner = new OrchestrationDb(filename)
  const content = JSON.stringify(
    buildStructuredJournalArchive({
      agent: 'claude',
      processIncarnation: 'frozen-owner',
      hasOlder: false,
      items: [
        {
          itemId: 'frozen-item',
          observedAt: 1,
          sequence: 1,
          revision: 1,
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: INLINE_TEXT }]
          }
        }
      ]
    })
  )
  try {
    const run = owner.createRun({
      objective: 'Keep pending Dispatch and old archived output',
      coordinatorHandle: 'term_owner',
      coordinatorPaneKey: null
    })
    const inline = appendDispatch(owner, run.id, 'inline')
    const old = appendDispatch(owner, run.id, 'old')
    const pending = appendDispatch(owner, run.id, 'pending')
    const oldContent = JSON.stringify({
      lines: [OLD_TAIL],
      truncated: false,
      terminalStatus: 'exited',
      warnings: []
    })
    owner.storeWorkerTerminalArchive({
      dispatchId: inline.dispatchId,
      resourceId: inline.resourceId,
      kind: 'structured_journal',
      content
    })
    owner.storeWorkerTerminalArchive({
      dispatchId: old.dispatchId,
      resourceId: old.resourceId,
      kind: 'terminal_tail',
      content: oldContent
    })
    if (mode === 'legacy') {
      owner.db.exec('PRAGMA journal_mode = DELETE; PRAGMA auto_vacuum = NONE; VACUUM')
      owner.db.pragma('journal_mode = WAL')
    }
    owner.db.exec(`CREATE TABLE reclaim_fixture(value);
      INSERT INTO reclaim_fixture VALUES (zeroblob(5 * 1024 * 1024));
      DROP TABLE reclaim_fixture;`)
    return { runId: run.id, inline, old, pending, content, oldContent }
  } finally {
    owner.close()
  }
}

function appendDispatch(owner: OrchestrationDb, runId: string, name: string): ArchivedDispatch {
  const { dispatch } = owner.createStartingWorkerDispatch({
    taskId: owner.createTask({ runId, spec: name }).id,
    startOptions: {},
    creator: { kind: 'system' },
    maxDepth: 9
  })
  owner.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: `term_${name}`,
    paneKey: `tab_${name}:${randomUUID()}`,
    processIncarnation: `inc_${name}`,
    worktreeId: 'wt_fixture',
    effects: [],
    setupState: 'not_configured',
    terminalOwnership: 'created'
  })
  owner.markWorkerDispatchReady(dispatch.id)
  const resource = owner.getWorkerTerminalResourceByOwner(dispatch.id)
  if (!resource) {
    throw new Error(`Missing resource for ${name}`)
  }
  return { dispatchId: dispatch.id, resourceId: resource.id, handle: resource.terminal_handle }
}

function openOwnerCopy(mode: 'incremental' | 'legacy') {
  const dir = mkdtempSync(join(root, `${mode}-`))
  const source = join(dir, 'source.db')
  const filename = join(dir, 'orchestration.db')
  const facts = seedOwner(source, mode)
  copyFileSync(source, filename)
  const unchanged = readFileSync(source)
  expect(readFileSync(filename).equals(unchanged)).toBe(true)
  const owner = new OrchestrationDb(filename)
  return {
    owner,
    facts,
    inode: statSync(filename).ino,
    free: Number(owner.db.pragma('freelist_count', { simple: true })),
    verifySource: () => expect(readFileSync(source).equals(unchanged)).toBe(true)
  }
}

function readPersistedMaintenanceState(filename: string) {
  const reader = new Database(filename, { readonly: true, fileMustExist: true, timeout: 0 })
  try {
    return {
      mode: reader.pragma('auto_vacuum', { simple: true }),
      free: Number(reader.pragma('freelist_count', { simple: true }))
    }
  } finally {
    reader.close()
  }
}

async function verifyArchives(owner: OrchestrationDb, facts: OwnerCopyFacts) {
  expect(owner.getWorkerTerminalArchive(facts.inline.dispatchId)?.content).toBe(facts.content)
  expect(owner.getWorkerTerminalArchive(facts.old.dispatchId)?.content).toBe(facts.oldContent)
  const oldReader = owner.db.prepare(`SELECT json_extract(content, '$.version') AS version,
    json_extract(content, '$.messages[0].blocks[0].text') AS body
    FROM worker_terminal_archives WHERE dispatch_id = ?`)
  expect(oldReader.get(facts.inline.dispatchId)).toEqual({ version: 1, body: INLINE_TEXT })
  for (const [kind, record] of [
    ['inline', facts.inline],
    ['old', facts.old]
  ] as const) {
    const read = await readArchivedWorkerOutput({
      db: owner,
      dispatchId: record.dispatchId,
      workerState: 'succeeded',
      resource: { id: record.resourceId, terminal_handle: record.handle, release_state: 'released' }
    })
    if (kind === 'inline') {
      expect(read).toMatchObject({
        source: 'transcript',
        archived: true,
        transcript: { messages: [{ blocks: [{ type: 'text', text: INLINE_TEXT }] }] }
      })
    } else {
      expect(read).toMatchObject({
        source: 'terminal',
        archived: true,
        terminal: { tail: [OLD_TAIL] }
      })
    }
  }
}

async function verifyReopenedOwner(filename: string, facts: OwnerCopyFacts, appendedId: string) {
  const reopened = new OrchestrationDb(filename)
  try {
    expect(reopened.db.pragma('auto_vacuum', { simple: true })).toBe(2)
    const wake = await readRunMailboxWakeSnapshot(reopened, facts.runId, Date.now())
    expect(wake?.rows.map(({ dispatchId }) => dispatchId).sort()).toEqual(
      [facts.inline.dispatchId, facts.old.dispatchId, facts.pending.dispatchId, appendedId].sort()
    )
    await verifyArchives(reopened, facts)
    expect(reopened.db.pragma('integrity_check', { simple: true })).toBe('ok')
  } finally {
    reopened.close()
  }
}

async function maintain(owner: OrchestrationDb, allowLegacy: boolean) {
  const before = workerFixture.exits.length
  const start = performance.now()
  await reclaimRunDatabaseOnShutdown(owner.filename, allowLegacy)
  const exits = await Promise.all(workerFixture.exits.slice(before))
  return { elapsed: performance.now() - start, exits }
}

describe('shutdown maintenance on exact disposable owner copies', () => {
  it.for(['incremental', 'legacy'] as const)(
    'reclaims %s pages without replacing the file or losing owner records',
    async (mode, { skip }) => {
      if (!hasConcurrentWalResetFix) {
        skip(true, 'requires a SQLite build with the concurrent WAL reset fix')
        return
      }
      const { owner, facts, inode, free, verifySource } = openOwnerCopy(mode)
      const filename = owner.filename
      const reader = new Database(filename, { readonly: true, fileMustExist: true, timeout: 0 })
      let appendedId: string
      try {
        expect(owner.db.pragma('auto_vacuum', { simple: true })).toBe(mode === 'legacy' ? 0 : 2)
        expect(free * Number(owner.db.pragma('page_size', { simple: true }))).toBeGreaterThan(
          4 * 1024 * 1024
        )
        reader.exec('BEGIN')
        const pinned = reader.prepare('SELECT content FROM worker_terminal_archives ORDER BY kind')
        const before = pinned.all()
        expect(before).toEqual([{ content: facts.content }, { content: facts.oldContent }])
        const pendingRead = readRunMailboxWakeSnapshot(owner, facts.runId, Date.now())
        const { elapsed, exits } = await maintain(owner, true)
        expect(elapsed).toBeLessThan(
          (mode === 'legacy' ? CONVERSION_DEADLINE_MS : RECLAIM_DEADLINE_MS) + TIMING_TOLERANCE_MS
        )
        expect(exits).toEqual(mode === 'legacy' ? [{ code: 0, signal: null }] : [])
        expect((await pendingRead)?.attentionFacts.get(facts.pending.dispatchId)).toMatchObject({
          dispatchStatus: 'dispatched'
        })
        const persisted = readPersistedMaintenanceState(filename)
        expect(persisted.mode).toBe(2)
        expect(persisted.free).toBeLessThan(free)
        expect(pinned.all()).toEqual(before)
        reader.exec('ROLLBACK')
        appendedId = appendDispatch(owner, facts.runId, 'appended').dispatchId
        expect(statSync(filename).ino).toBe(inode)
      } finally {
        reader.close()
        owner.close()
      }
      await verifyReopenedOwner(filename, facts, appendedId)
      verifySource()
    }
  )

  it.for(['lock', 'interrupt'] as const)(
    'leaves a recoverable legacy copy after %s without overrunning shutdown',
    async (fault, { skip }) => {
      if (!hasConcurrentWalResetFix) {
        skip(true, 'requires a SQLite build with the concurrent WAL reset fix')
        return
      }
      const { owner, facts, inode, free, verifySource } = openOwnerCopy('legacy')
      const filename = owner.filename
      const interruptPath = `${filename}.interrupt`
      let appendedId: string
      try {
        const disabled = await maintain(owner, false)
        expect(disabled.exits).toEqual([])
        expect(owner.db.pragma('auto_vacuum', { simple: true })).toBe(0)
        if (fault === 'lock') {
          owner.db.exec('BEGIN IMMEDIATE')
        } else {
          writeFileSync(interruptPath, '')
        }
        const pendingRead = readRunMailboxWakeSnapshot(owner, facts.runId, Date.now())
        const { elapsed, exits } = await maintain(owner, true)
        expect(elapsed).toBeLessThan(CONVERSION_DEADLINE_MS + TIMING_TOLERANCE_MS)
        if (fault === 'lock') {
          expect(owner.db.isTransaction).toBe(true)
          expect(exits).toEqual([{ code: 1, signal: null }])
          owner.db.exec('COMMIT')
          expect(
            owner.db
              .prepare(
                "SELECT name FROM sqlite_master WHERE name = 'orchestration_legacy_conversion'"
              )
              .get()
          ).toBeUndefined()
        } else {
          expect(exits).toEqual([{ code: null, signal: 'SIGKILL' }])
          expect(existsSync(`${filename}.entered`)).toBe(true)
          expect(
            owner.db.prepare('SELECT attempts FROM orchestration_legacy_conversion').get()
          ).toEqual({
            attempts: 1
          })
          rmSync(interruptPath)
        }
        expect((await pendingRead)?.attentionFacts.get(facts.pending.dispatchId)).toMatchObject({
          dispatchStatus: 'dispatched'
        })
        const stalled = readPersistedMaintenanceState(filename)
        expect(stalled.mode).toBe(0)
        // The committed attempt marker can consume one free page even though VACUUM did no work.
        expect(stalled.free).toBeGreaterThanOrEqual(free - (fault === 'interrupt' ? 1 : 0))
        await verifyArchives(owner, facts)

        appendedId = appendDispatch(owner, facts.runId, 'appended-after-no-progress').dispatchId
        const retry = await maintain(owner, true)
        expect(retry.elapsed).toBeLessThan(CONVERSION_DEADLINE_MS + TIMING_TOLERANCE_MS)
        expect(retry.exits).toEqual([{ code: 0, signal: null }])
        const recovered = readPersistedMaintenanceState(filename)
        expect(recovered.mode).toBe(2)
        expect(recovered.free).toBeLessThan(free)
        expect(statSync(filename).ino).toBe(inode)
      } finally {
        owner.close()
      }
      await verifyReopenedOwner(filename, facts, appendedId)
      verifySource()
    }
  )
})
