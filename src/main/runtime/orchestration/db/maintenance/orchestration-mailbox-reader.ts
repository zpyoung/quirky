import { Worker } from 'node:worker_threads'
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

function startSqliteWorker(data: string | { reclaimPath: string }): Worker {
  return new Worker(
    resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      QUIRKYD_ORCHESTRATION_SQLITE_WORKER_ENTRY
    ),
    { workerData: data, execArgv: [] }
  )
}

export async function reclaimRunDatabaseOnShutdown(filename: string): Promise<void> {
  if (filename === ':memory:') {
    return
  }
  let worker: Worker
  try {
    worker = startSqliteWorker({ reclaimPath: filename })
  } catch {
    return
  }
  worker.unref()
  const { promise, resolve } = Promise.withResolvers<void>()
  const done = () => {
    clearTimeout(timer)
    resolve()
  }
  const timer = setTimeout(() => {
    void worker.terminate().catch(() => undefined)
    resolve()
  }, 500)
  worker.once('error', done)
  worker.once('exit', done)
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
