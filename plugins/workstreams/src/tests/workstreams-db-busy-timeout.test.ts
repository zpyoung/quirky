import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterEach, expect, it } from 'vitest'
import { WorkstreamsDb } from '../store/workstreams-db'

const directories: string[] = []
const lockHolders: Worker[] = []
const stores: WorkstreamsDb[] = []

afterEach(async () => {
  await Promise.all(lockHolders.splice(0).map((worker) => worker.terminate()))
  for (const store of stores.splice(0)) {
    store.close()
  }
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function storePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-workstreams-busy-'))
  directories.push(directory)
  return join(directory, 'workstreams.sqlite')
}

// The holder lives on another thread because the busy wait blocks this one.
async function holdLock(source: string, path: string, holdMs: number): Promise<void> {
  const worker = new Worker(source, { eval: true, workerData: { path, holdMs } })
  lockHolders.push(worker)
  await new Promise<void>((resolve, reject) => {
    worker.once('message', () => resolve())
    worker.once('error', reject)
  })
}

it('opens the store while the plugin worker is mid-write on the same file instead of failing with "database is locked"', async () => {
  const path = storePath()
  new WorkstreamsDb(path).close()
  await holdLock(
    `
    const { parentPort, workerData } = require('node:worker_threads')
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(workerData.path)
    db.exec('BEGIN IMMEDIATE')
    db.exec("INSERT INTO meta(key, value) VALUES ('held-by', 'plugin worker')")
    parentPort.postMessage('locked')
    setTimeout(() => {
      db.exec('COMMIT')
      db.close()
    }, workerData.holdMs)
  `,
    path,
    300
  )

  const store = new WorkstreamsDb(path)
  stores.push(store)

  expect(store.db.prepare("SELECT value FROM meta WHERE key = 'held-by'").get()).toEqual({
    value: 'plugin worker'
  })
})

it('waits at the journal mode switch while another connection holds the file exclusively', async () => {
  const path = storePath()
  await holdLock(
    `
    const { parentPort, workerData } = require('node:worker_threads')
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(workerData.path)
    db.exec('PRAGMA journal_mode = DELETE')
    db.exec('CREATE TABLE held (id INTEGER)')
    db.exec('BEGIN EXCLUSIVE')
    db.exec('INSERT INTO held VALUES (1)')
    parentPort.postMessage('locked')
    setTimeout(() => {
      db.exec('COMMIT')
      db.close()
    }, workerData.holdMs)
  `,
    path,
    300
  )

  const store = new WorkstreamsDb(path)
  stores.push(store)

  expect(store.db.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
  expect(store.db.prepare('SELECT id FROM held').all()).toEqual([{ id: 1 }])
})
