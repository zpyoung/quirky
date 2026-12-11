import { parentPort, workerData } from 'node:worker_threads'
import Database from '../../../../sqlite/sync-database'
import {
  readMailboxWakeSnapshot,
  type MailboxWakeRequest,
  type MailboxWakeReply
} from './mailbox-wake-snapshot'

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
