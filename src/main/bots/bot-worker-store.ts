import { botWorkerSchema, type BotWorker } from '../../shared/bots/bot-worker'
import { BotChannelStore } from './bot-channel-store'
import { rowsOf } from './bot-side-store'

export class BotWorkerStore extends BotChannelStore {
  saveWorker(worker: BotWorker): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO bot_workers (host_id, pane_key, session_id, bot_id, chat_id, worker_json)
       VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(
          worker.hostId,
          worker.paneKey,
          worker.sessionId,
          worker.botId,
          worker.chatId,
          JSON.stringify(worker)
        )
    )
  }

  workerForPane(hostId: string, paneKey: string): BotWorker | null {
    const row = this.database
      .connection()
      .prepare('SELECT worker_json FROM bot_workers WHERE host_id = ? AND pane_key = ?')
      .get(hostId, paneKey)
    return rowsOf(botWorkerSchema, row === undefined ? [] : [row], 'worker_json')[0] ?? null
  }

  workerForSession(hostId: string, sessionId: string): BotWorker | null {
    const row = this.database
      .connection()
      .prepare('SELECT worker_json FROM bot_workers WHERE host_id = ? AND session_id = ?')
      .get(hostId, sessionId)
    return rowsOf(botWorkerSchema, row === undefined ? [] : [row], 'worker_json')[0] ?? null
  }

  listChatWorkers(botId: string, chatIds: string[]): BotWorker[] {
    if (chatIds.length === 0) {
      return []
    }
    return rowsOf(
      botWorkerSchema,
      this.database
        .connection()
        .prepare(
          `SELECT worker_json FROM bot_workers
       WHERE bot_id = ? AND chat_id IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC`
        )
        .all(botId, JSON.stringify(chatIds)),
      'worker_json'
    )
  }
}
