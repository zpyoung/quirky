import { Worker } from 'node:worker_threads'
import { forkProcess } from '@quirky/process-host/fork-process'
import type { SpawnedProcess } from '@quirky/process-host/process-spec'
import { QUIRKYD_ORCHESTRATION_SQLITE_WORKER_ENTRY } from '../../../../../shared/quirkyd-artifacts'
import { LazyWorkerThreadHost } from '../../../../lazy-worker-thread-host'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../../../worker-thread-entry-path'
import type { OrchestrationDb } from '../orchestration-db'
import {
  readMailboxWakeSnapshot,
  type MailboxWakeReply,
  type MailboxWakeSnapshot
} from './mailbox-wake-snapshot'

function sqliteWorkerEntryPath(): string {
  return resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    QUIRKYD_ORCHESTRATION_SQLITE_WORKER_ENTRY
  )
}

function startSqliteWorker(
  data: string | { reclaimPath: string; allowLegacyConversion: boolean }
): Worker {
  return new Worker(sqliteWorkerEntryPath(), { workerData: data, execArgv: [] })
}

export async function reclaimRunDatabaseOnShutdown(
  filename: string,
  allowLegacyConversion: boolean
): Promise<void> {
  if (filename === ':memory:') {
    return
  }
  let worker: Worker
  try {
    worker = startSqliteWorker({ reclaimPath: filename, allowLegacyConversion })
  } catch {
    return
  }
  worker.unref()
  const { promise, resolve } = Promise.withResolvers<boolean>()
  let legacy = false
  worker.once('message', (message: unknown) => {
    legacy = message === 'legacy'
  })
  const done = () => {
    clearTimeout(timer)
    resolve(legacy)
  }
  const timer = setTimeout(() => {
    void worker.terminate().catch(() => undefined)
    resolve(false)
  }, 500)
  worker.once('error', done)
  worker.once('exit', done)
  if ((await promise) && allowLegacyConversion) {
    await startLegacyConversion(filename)
  }
}

async function startLegacyConversion(filename: string): Promise<void> {
  let child: SpawnedProcess
  try {
    child = forkProcess({
      modulePath: sqliteWorkerEntryPath(),
      args: ['--convert-orchestration-db', filename],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' },
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execArgv: []
    })
  } catch {
    return
  }
  child.unref()
  const { promise, resolve } = Promise.withResolvers<void>()
  const timer = setTimeout(() => {
    child.kill('SIGKILL')
    resolve()
  }, 2_500)
  const done = () => {
    clearTimeout(timer)
    resolve()
  }
  child.once('error', done)
  child.once('exit', done)
  await promise
}

const READ_BUDGET_MS = 3_000
const IDLE_MS = 60_000
const MAX_REQUESTS = 8

type MailboxDb = Pick<OrchestrationDb, 'db' | 'filename'>

class MailboxReader {
  private readonly pending = new Map<
    string,
    {
      promise: Promise<MailboxWakeSnapshot>
      finish: (snapshot: MailboxWakeSnapshot) => void
    }
  >()
  private retryAt = 0
  private readonly host: LazyWorkerThreadHost<MailboxWakeReply>

  constructor(filename: string) {
    const unavailable = () => {
      this.retryAt = Date.now() + IDLE_MS
      this.stop()
    }
    this.host = new LazyWorkerThreadHost({
      factory: () => startSqliteWorker(filename),
      idleTeardownMs: IDLE_MS,
      awaitRetirement: true,
      onMessage: ({ runId, result }) => {
        const request = this.pending.get(runId)
        this.pending.delete(runId)
        request?.finish(result)
        if (this.pending.size === 0) {
          this.host.scheduleIdleTeardown()
        }
      },
      isIdle: () => this.pending.size === 0,
      onUnavailable: unavailable,
      onError: unavailable,
      onExit: unavailable
    })
  }

  read(runId: string, now: number): Promise<MailboxWakeSnapshot> {
    const joining = this.pending.get(runId)
    if (joining) {
      return joining.promise
    }
    if (this.pending.size >= MAX_REQUESTS || Date.now() < this.retryAt) {
      return Promise.resolve(null)
    }
    const worker = this.host.ensure()
    if (!worker) {
      return Promise.resolve(null)
    }
    this.host.clearIdleTimer()
    const { promise, resolve } = Promise.withResolvers<MailboxWakeSnapshot>()
    const timeout = setTimeout(() => resolve(null), READ_BUDGET_MS)
    this.pending.set(runId, {
      promise,
      finish: (snapshot) => {
        clearTimeout(timeout)
        resolve(snapshot)
      }
    })
    worker.postMessage({ runId, now })
    return promise
  }

  stop(): void {
    this.host.destroy()
    for (const entry of this.pending.values()) {
      entry.finish(null)
    }
    this.pending.clear()
  }
}

const readers = new WeakMap<MailboxDb, MailboxReader>()

export function readRunMailboxWakeSnapshot(
  db: MailboxDb,
  runId: string,
  now: number
): Promise<MailboxWakeSnapshot> {
  if (db.filename === ':memory:') {
    return Promise.resolve(readMailboxWakeSnapshot(db.db, runId, now))
  }
  let reader = readers.get(db)
  if (!reader) {
    reader = new MailboxReader(db.filename)
    readers.set(db, reader)
  }
  return reader.read(runId, now)
}

export function stopRunMailboxReader(db: MailboxDb): void {
  const reader = readers.get(db)
  readers.delete(db)
  reader?.stop()
}
