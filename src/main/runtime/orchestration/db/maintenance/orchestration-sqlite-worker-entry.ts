import { Worker, parentPort, workerData } from 'node:worker_threads'
import Database from '../../../../sqlite/sync-database'
import {
  convertLegacyOrchestrationDb,
  reclaimOrchestrationDbPages
} from './orchestration-db-reclaim'
import {
  readMailboxWakeSnapshot,
  type MailboxWakeRequest,
  type MailboxWakeReply
} from './mailbox-wake-snapshot'

const conversionPath =
  process.connected && process.argv[2] === '--convert-orchestration-db'
    ? process.argv[3]
    : undefined
if (!parentPort && conversionPath) {
  const worker = new Worker(__filename, {
    workerData: { convertPath: conversionPath },
    execArgv: []
  })
  // The watchdog lives outside the native SQLite call, even when VACUUM or its disk is stuck.
  const abandon = () => process.kill(process.pid, 'SIGKILL')
  const timer = setTimeout(abandon, 2_000)
  process.once('disconnect', abandon)
  worker.once('error', () => {})
  worker.once('exit', (code) => {
    clearTimeout(timer)
    process.off('disconnect', abandon)
    process.exitCode = code
    if (process.connected) {
      process.disconnect?.()
    }
  })
}

if (parentPort && workerData && typeof workerData.convertPath === 'string') {
  const db = new Database(workerData.convertPath, { fileMustExist: true, timeout: 0 })
  try {
    db.exec('PRAGMA busy_timeout = 0')
    if (convertLegacyOrchestrationDb(db, workerData.convertPath)) {
      db.pragma('wal_checkpoint(TRUNCATE)')
    }
  } finally {
    db.close()
  }
}

if (parentPort && workerData && typeof workerData.reclaimPath === 'string') {
  const db = new Database(workerData.reclaimPath, { fileMustExist: true, timeout: 0 })
  try {
    db.exec('PRAGMA busy_timeout = 0; PRAGMA synchronous = NORMAL')
    reclaimOrchestrationDbPages(db)
    if (
      workerData.allowLegacyConversion === true &&
      db.pragma('auto_vacuum', { simple: true }) === 0
    ) {
      parentPort.postMessage('legacy')
    }
  } finally {
    db.close()
  }
}

if (parentPort && typeof workerData === 'string') {
  const port = parentPort
  const db = new Database(workerData, { readonly: true, fileMustExist: true, timeout: 0 })
  port.on('message', ({ runId, now }: MailboxWakeRequest) => {
    const reply: MailboxWakeReply = { runId, result: null }
    try {
      db.exec('BEGIN')
      reply.result = readMailboxWakeSnapshot(db, runId, now)
    } finally {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      port.postMessage(reply)
    }
  })
  port.once('close', () => db.close())
}
