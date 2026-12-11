import { build } from 'esbuild'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ProfileStateSqliteAuthority } from './profile-state-sqlite-authority'
import { ProfileStateRevisionConflictError } from './profile-state-document-validation'
import { openProfileStateDatabase } from './profile-state-database'
import { readProfileStateSnapshot } from './profile-state-documents'
import { ProfileStateWorkerAuthority } from './profile-state-worker-authority'
import { ProfileStateWriterThread } from './profile-state-writer-thread'
import {
  ProfileStateWriteWorkerClient,
  profileStateWriterFailureOutcome,
  resolveProfileStateWriterWorkerPath
} from './profile-state-writer-worker-client'

let bundleRoot: string
let workerPath: string
const roots: string[] = []
const clients: ProfileStateWriteWorkerClient[] = []
const authorities: ProfileStateWorkerAuthority[] = []

beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'quirky-writer-bundle-'))
  workerPath = join(bundleRoot, 'profile-state-writer-worker-entry.js')
  await build({
    entryPoints: [
      resolve('src/main/persistence/profile-state/profile-state-writer-worker-entry.ts')
    ],
    outfile: workerPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
})

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close().catch(() => {})))
  await Promise.all(authorities.splice(0).map((authority) => authority.close().catch(() => {})))
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
afterAll(() => rmSync(bundleRoot, { recursive: true, force: true }))

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'quirky-writer-'))
  roots.push(root)
  const path = join(root, 'profile-state.db')
  const profileId = 'writer-test'
  const db = openProfileStateDatabase(path, profileId)
  db.db.close()
  const authority = new ProfileStateSqliteAuthority(path, profileId)
  authority.readInitialState().takeParsedState?.()
  authority.writeCompleteSerializedDomains([{ domain: 'settings', payload: '{"theme":"dark"}' }])
  const initialization = authority.retireForWorker()
  return { root, path, profileId, authority, initialization }
}

function clientFor(
  initialization: ReturnType<typeof fixture>['initialization'],
  path = workerPath,
  slowWarningMs = 5000
) {
  const client = new ProfileStateWriteWorkerClient(initialization, {
    workerPath: path,
    slowWarningMs
  })
  clients.push(client)
  return client
}

function readState(path: string, profileId: string): unknown {
  const db = openProfileStateDatabase(path, profileId)
  try {
    return JSON.parse(readProfileStateSnapshot(db.db).json)
  } finally {
    db.db.close()
  }
}

function script(root: string, source: string): string {
  const path = join(root, 'fault-worker.cjs')
  writeFileSync(path, source)
  return path
}

describe('persistent profile state write worker', () => {
  it('commits full, selective, automation and byte payloads, exports and releases the database', async () => {
    const f = fixture()
    const client = clientFor(f.initialization)
    await client.ready
    expect(
      await client.writeSerializedDomains([{ domain: 'ui', payload: '{"note":"hi \\ud800"}' }])
    ).toBe(2)
    const run = {
      id: 'run-1',
      output: 'first',
      toJSON() {
        return { id: this.id, output: this.output }
      }
    }
    const write = client.writeSerializedAutomationRuns([], [run])
    run.output = 'changed after capture'
    expect(await write).toBe(3)
    const exported = join(f.root, 'state.json')
    expect(await client.writeJsonExport(exported)).toBe(3)
    expect(JSON.parse(readFileSync(exported, 'utf8'))).toEqual({
      settings: { theme: 'dark' },
      ui: { note: 'hi \ud800' },
      automationRuns: [{ id: 'run-1', output: 'first' }]
    })
    const dataFile = join(f.root, 'quirky-data.json')
    expect(await client.writeLatestJsonExport(dataFile)).toBe(3)
    expect(readFileSync(`${dataFile}.sqlite-export.3.json`, 'utf8')).toBe(
      readFileSync(exported, 'utf8')
    )
    expect(existsSync(dataFile)).toBe(false)
    expect(await client.writeSerializedState(Buffer.from('{"settings":{"theme":"light"}}'))).toBe(4)
    expect(await client.assertCurrentRevision()).toBe(4)
    await client.close()
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({ settings: { theme: 'light' } })
    rmSync(f.root, { recursive: true })
    expect(existsSync(f.root)).toBe(false)
  })

  it.each(['workspaceSession', 'workspaceSessionsByHostId'] as const)(
    'writes acknowledged session deltas without losing untouched entries: %s',
    async (domain) => {
      const f = fixture()
      const client = clientFor(f.initialization)
      await client.ready
      const retained = { filePath: '/demo/keep.txt', dirtyDraftContent: 'kept'.repeat(512) }
      const model: {
        tabsByWorktree: Record<string, string[]>
        openFilesByWorktree: Record<string, (typeof retained)[]>
        activeTabId: string
      } = {
        tabsByWorktree: { first: ['before'], removed: ['old'] },
        openFilesByWorktree: { first: [retained] },
        activeTabId: 'main-normalized'
      }
      const partition = () => (domain === 'workspaceSession' ? model : { 'ssh:host': model })
      const replacement = () => [{ domain, payload: JSON.stringify(partition()) }]
      // Whole-state imports leave whole rows. A no-op selective write still acknowledges these bytes.
      await client.writeSerializedState(Buffer.from(JSON.stringify({ [domain]: partition() })))
      await client.writeSerializedDomains(replacement())

      const post = vi.spyOn(ProfileStateWriterThread.prototype, 'post')
      try {
        model.tabsByWorktree = { second: ['new'], first: ['changed'] }
        await client.writeSerializedDomains(replacement())
        expect(post.mock.lastCall?.[0]).toMatchObject({
          command: 'write-domains',
          replacements: [],
          deltas: [expect.objectContaining({ domain })]
        })
        expect(JSON.stringify(post.mock.lastCall?.[0])).not.toContain(retained.dirtyDraftContent)
        expect(readState(f.path, f.profileId)).toEqual({ [domain]: partition() })
        const committed = JSON.stringify(partition())

        model.tabsByWorktree.first?.splice(0, 1, 'must not commit')
        await expect(
          client.writeSerializedDomains([...replacement(), { domain: 'settings', payload: '{' }])
        ).rejects.toMatchObject({ code: 'profile-state-write-failed', outcome: 'known-failure' })
        expect(JSON.stringify(readState(f.path, f.profileId))).toBe(`{"${domain}":${committed}}`)
        model.tabsByWorktree = { first: ['after failure'], second: ['new'] }
        await client.writeSerializedDomains(replacement())
        expect(JSON.stringify(readState(f.path, f.profileId))).toBe(
          JSON.stringify({ [domain]: partition() })
        )
      } finally {
        post.mockRestore()
      }
    }
  )

  it('requires a present admitted database and refuses startup revision races', async () => {
    const f = fixture()
    const peer = new ProfileStateSqliteAuthority(f.path, f.profileId)
    peer.readInitialState()
    peer.writeSerializedDomains([{ domain: 'settings', payload: '{"peer":true}' }])
    peer.close()
    const client = clientFor(f.initialization)
    await expect(client.ready).rejects.toBeInstanceOf(ProfileStateRevisionConflictError)
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({ settings: { peer: true } })
    const missing = clientFor({ ...f.initialization, databasePath: join(f.root, 'missing.db') })
    await expect(missing.ready).rejects.toMatchObject({ code: 'unreadable' })
    await missing.close()
    expect(existsSync(join(f.root, 'missing.db'))).toBe(false)
  })

  it('permanently retires bootstrap authority and refuses subsequent calls', () => {
    const f = fixture()
    for (const call of [
      () => f.authority.readInitialState(),
      () => f.authority.readAcceptedState('{}'),
      () => f.authority.readSerializedState(),
      () => f.authority.writeSerializedDomains([]),
      () => f.authority.writeCompleteSerializedDomains([]),
      () => f.authority.writeSerializedAutomationRuns([], []),
      () => f.authority.writeSerializedState(Buffer.from('{}')),
      () => f.authority.writeJsonExport(join(f.root, 'export.json')),
      () => f.authority.scheduleBackup(),
      () => f.authority.assertCurrentRevision(),
      () => f.authority.initializeFromRevision(1),
      () => f.authority.retireForWorker(),
      () => f.authority.close()
    ]) {
      expect(call).toThrow(/retired/)
    }
  })

  it('preserves known validation failures and rejects a peer at the no-op fence', async () => {
    const f = fixture()
    const client = clientFor(f.initialization)
    await client.ready
    await expect(
      client.writeSerializedDomains([{ domain: 'settings', payload: '{' }])
    ).rejects.toMatchObject({ code: 'profile-state-write-failed', outcome: 'known-failure' })
    expect(await client.assertCurrentRevision()).toBe(1)
    const peer = new ProfileStateSqliteAuthority(f.path, f.profileId)
    peer.readInitialState()
    peer.writeSerializedDomains([{ domain: 'ui', payload: '{"peer":true}' }])
    peer.close()
    const failure = await client.assertCurrentRevision().catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(ProfileStateRevisionConflictError)
    expect(profileStateWriterFailureOutcome(failure)).toBe('known-failure')
    await expect(
      client.writeSerializedDomains([{ domain: 'settings', payload: '{}' }])
    ).rejects.toBeInstanceOf(ProfileStateRevisionConflictError)
  })

  it('rejects a second materialized write and waits for the first before close', async () => {
    const f = fixture()
    const delayed = script(
      f.root,
      `
      const { MessagePort } = require('node:worker_threads')
      const send = MessagePort.prototype.postMessage
      MessagePort.prototype.postMessage = function(value, ...rest) {
        if (value?.id === 1 && value.ok) { setTimeout(() => send.call(this, value, ...rest), 60); return }
        return send.call(this, value, ...rest)
      }
      require(${JSON.stringify(workerPath)})
    `
    )
    const client = clientFor(f.initialization, delayed)
    await client.ready
    const first = client.writeSerializedDomains([{ domain: 'settings', payload: '{"first":true}' }])
    await expect(
      client.writeSerializedDomains([{ domain: 'settings', payload: '{"second":true}' }])
    ).rejects.toMatchObject({ code: 'profile-state-writer-busy' })
    const closing = client.close()
    expect(await first).toBe(2)
    await closing
    expect(readState(f.path, f.profileId)).toEqual({ settings: { first: true } })
    await expect(client.assertCurrentRevision()).rejects.toMatchObject({
      code: 'profile-state-writer-closed'
    })
  })

  it('accepts a commit acknowledged after the slow warning and keeps the same worker', async () => {
    const f = fixture()
    const delayed = script(
      f.root,
      `
      const { MessagePort } = require('node:worker_threads')
      const send = MessagePort.prototype.postMessage
      MessagePort.prototype.postMessage = function(value, ...rest) {
        if (value?.id === 1 && value.ok) { setTimeout(() => send.call(this, value, ...rest), 200); return }
        return send.call(this, value, ...rest)
      }
      require(${JSON.stringify(workerPath)})
    `
    )
    const client = clientFor(f.initialization, delayed, 20)
    await client.ready
    expect(
      await client.writeSerializedDomains([{ domain: 'settings', payload: '{"delayed":true}' }])
    ).toBe(2)
    expect(await client.writeSerializedDomains([{ domain: 'ui', payload: '{"after":true}' }])).toBe(
      3
    )
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({
      settings: { delayed: true },
      ui: { after: true }
    })
  })

  it('waits for actual worker exit after receiving its close acknowledgement', async () => {
    const f = fixture()
    const marker = join(f.root, 'worker-exited.txt')
    const delayedExit = script(
      f.root,
      `
      const { MessagePort } = require('node:worker_threads')
      const send = MessagePort.prototype.postMessage
      MessagePort.prototype.postMessage = function(value, ...rest) {
        if (value?.id === 1 && value.ok) {
          setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'released'), 60)
        }
        return send.call(this, value, ...rest)
      }
      require(${JSON.stringify(workerPath)})
    `
    )
    const client = clientFor(f.initialization, delayedExit)
    await client.ready
    await client.close()
    expect(readFileSync(marker, 'utf8')).toBe('released')
  })

  it('reports post-commit worker death as indeterminate without replaying the committed write', async () => {
    const f = fixture()
    const crashAfterCommit = script(
      f.root,
      `
      const { MessagePort } = require('node:worker_threads')
      const send = MessagePort.prototype.postMessage
      MessagePort.prototype.postMessage = function(value, ...rest) {
        if (value?.id === 1 && value.ok) process.exit(13)
        return send.call(this, value, ...rest)
      }
      require(${JSON.stringify(workerPath)})
    `
    )
    const client = clientFor(f.initialization, crashAfterCommit)
    await client.ready
    const failure = await client
      .writeSerializedDomains([{ domain: 'settings', payload: '{"committed":true}' }])
      .catch((error: unknown) => error)
    expect(profileStateWriterFailureOutcome(failure)).toBe('indeterminate')
    await expect(client.assertCurrentRevision()).rejects.toBe(failure)
    await client.close()
    expect(readState(f.path, f.profileId)).toEqual({ settings: { committed: true } })
  })

  it.each(['mismatch', 'exit'])(
    'fails closed after a dispatched %s and awaits actual exit',
    async (mode) => {
      const f = fixture()
      const broken = script(
        f.root,
        `
      const { parentPort } = require('node:worker_threads')
      parentPort.postMessage({ id: 0, ok: true, revision: 1 })
      parentPort.on('message', request => {
        if (${JSON.stringify(mode)} === 'exit') process.exit(0)
        if (${JSON.stringify(mode)} === 'mismatch') parentPort.postMessage({ id: request.id + 1, ok: true, revision: 2 })
      })
    `
      )
      const client = clientFor(f.initialization, broken)
      await client.ready
      const failure = await client
        .writeSerializedDomains([{ domain: 'settings', payload: '{}' }])
        .catch((error: unknown) => error)
      expect(profileStateWriterFailureOutcome(failure)).toBe('indeterminate')
      await client.close()
      expect(readState(f.path, f.profileId)).toEqual({ settings: { theme: 'dark' } })
      rmSync(f.root, { recursive: true })
    }
  )

  it.each(['before commit', 'after commit', 'aborted'] as const)(
    'fences recovery after a writer exits (%s)',
    async (mode) => {
      const f = fixture()
      const interruptedPath = join(f.root, 'interrupted-worker.cjs')
      const marker = JSON.stringify(join(f.root, 'interrupted-once'))
      const exitOnce = `if (!require('node:fs').existsSync(${marker})) { require('node:fs').writeFileSync(${marker}, ''); process.exit(17) }`
      await build({
        entryPoints: [
          resolve('src/main/persistence/profile-state/profile-state-writer-worker-entry.ts')
        ],
        outfile: interruptedPath,
        bundle: true,
        platform: 'node',
        format: 'cjs',
        logLevel: 'silent',
        plugins: [
          {
            name: 'interrupt-transaction',
            setup(builder) {
              builder.onLoad({ filter: /profile-state-write-transaction\.ts$/ }, (args) => ({
                contents: readFileSync(args.path, 'utf8').replace(
                  "db.exec('COMMIT')",
                  mode === 'after commit'
                    ? `db.exec('COMMIT'); ${exitOnce}`
                    : `${exitOnce}; db.exec('COMMIT')`
                ),
                loader: 'ts'
              }))
            }
          }
        ]
      })
      const failures: Error[] = []
      const authority = new ProfileStateWorkerAuthority(f.initialization, {
        workerPath: interruptedPath,
        onFailure: (error) => failures.push(error)
      })
      authorities.push(authority)
      await authority.ready
      const interrupted = await authority
        .writeSerializedDomains([{ domain: 'settings', payload: '{"interrupted":true}' }])
        .catch((error: unknown) => error)
      expect(profileStateWriterFailureOutcome(interrupted)).toBe('indeterminate')
      if (mode === 'before commit') {
        await authority.assertWritable()
        await authority.writeSerializedDomains([{ domain: 'ui', payload: '{"recovered":true}' }])
        expect(failures).toEqual([])
      } else {
        await (mode === 'aborted'
          ? authority.abort()
          : expect(authority.assertWritable()).rejects.toBeInstanceOf(
              ProfileStateRevisionConflictError
            ))
        await expect(
          authority.writeSerializedDomains([{ domain: 'settings', payload: '{"overwrite":true}' }])
        ).rejects.toBe(interrupted)
        expect(failures).toEqual([interrupted])
      }
      await authority.close()
      expect(readState(f.path, f.profileId)).toEqual(
        mode === 'before commit'
          ? { settings: { theme: 'dark' }, ui: { recovered: true } }
          : { settings: mode === 'after commit' ? { interrupted: true } : { theme: 'dark' } }
      )
    }
  )

  it('aborts an active request without treating the pending write as rolled back', async () => {
    const f = fixture()
    const hung = script(
      f.root,
      `
      const { parentPort } = require('node:worker_threads')
      parentPort.postMessage({ id: 0, ok: true, revision: 1 })
      parentPort.on('message', () => {})
    `
    )
    const client = clientFor(f.initialization, hung)
    await client.ready
    const write = client.writeSerializedDomains([{ domain: 'settings', payload: '{}' }])
    const failed = expect(write).rejects.toMatchObject({ outcome: 'indeterminate' })
    await client.abort()
    await failed
    await client.close()
  })

  it('resolves flat and shared-chunk entry layouts', () => {
    expect(resolveProfileStateWriterWorkerPath(bundleRoot)).toBe(workerPath)
    expect(resolveProfileStateWriterWorkerPath(join(bundleRoot, 'chunks'))).toBe(workerPath)
  })
})
