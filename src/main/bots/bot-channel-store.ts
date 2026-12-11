import { botChatSchema } from '../../shared/bots/bot-schema'
import { BotSideStore, rowsOf } from './bot-side-store'

export type BotChannelPurgeTarget = { kind: 'session' | 'item'; id: string }

const LEGACY_SESSION = `origin IS NULL AND bot_id IS NULL AND binding_id IS NULL AND thread_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM all_bot_chats WHERE session_id = retired.session_id)
  AND NOT EXISTS (SELECT 1 FROM bot_channel_session_purges WHERE kind = 'session' AND subject_id = retired.session_id)`

function readColumn(row: unknown, name: string): string | null {
  const value = typeof row === 'object' && row !== null ? Reflect.get(row, name) : null
  return typeof value === 'string' ? value : null
}

export class BotChannelStore extends BotSideStore {
  hasBotRecords(): boolean {
    return this.database.connection().prepare('SELECT 1 FROM bots LIMIT 1').get() !== undefined
  }

  listLegacyRetiredSessionIds(): string[] {
    return this.database
      .connection()
      .prepare(
        `SELECT session_id FROM bot_retired_channel_sessions retired WHERE ${LEGACY_SESSION}`
      )
      .all()
      .flatMap((row) => {
        const id = readColumn(row, 'session_id')
        return id === null ? [] : [id]
      })
  }

  stageLegacySessionPurge(id: string): boolean {
    return this.database.write(
      (db) =>
        Number(
          db
            .prepare(
              `INSERT INTO bot_channel_session_purges (kind, subject_id)
       SELECT 'session', session_id FROM bot_retired_channel_sessions retired
       WHERE session_id = ? AND ${LEGACY_SESSION}`
            )
            .run(id).changes
        ) === 1
    )
  }

  claimSlackRefusal(workspaceId: string, senderId: string, at: number, nextAt: number): boolean {
    return this.database.write((db) => {
      db.prepare('DELETE FROM bot_slack_refusals WHERE next_ms <= ?').run(at)
      return (
        Number(
          db
            .prepare(`INSERT INTO bot_slack_refusals (workspace_id, sender_id, next_ms)
        VALUES (?, ?, ?) ON CONFLICT(workspace_id, sender_id) DO NOTHING`)
            .run(workspaceId, senderId, nextAt).changes
        ) === 1
      )
    })
  }

  clearSlackRefusals(workspaceId: string): void {
    this.database.write((db) =>
      db.prepare('DELETE FROM bot_slack_refusals WHERE workspace_id = ?').run(workspaceId)
    )
  }

  channelBindingIds(botId: string): string[] {
    const rows = this.database
      .connection()
      .prepare(`
      SELECT binding_id FROM bot_channel_chats WHERE bot_id = ?
      UNION SELECT binding_id FROM bot_channel_receipts WHERE bot_id = ?
      UNION SELECT binding_id FROM bot_retired_channel_sessions WHERE bot_id = ?
    `)
      .all(botId, botId, botId)
    return rows.flatMap((row) => {
      const id = readColumn(row, 'binding_id')
      return id === null ? [] : [id]
    })
  }

  slackWorkspaceBindings(workspaceId: string): { botId: string; bindingId: string }[] {
    const prefix = `slack:${workspaceId}:`
    const rows = this.database
      .connection()
      .prepare(`
      SELECT bot_id, binding_id FROM bot_channel_chats WHERE substr(thread_id, 1, length(?)) = ?
      UNION SELECT bot_id, binding_id FROM bot_channel_receipts WHERE substr(event_id, 1, length(?)) = ?
      UNION SELECT bot_id, binding_id FROM bot_retired_channel_sessions WHERE substr(thread_id, 1, length(?)) = ?
    `)
      .all(prefix, prefix, prefix, prefix, prefix, prefix)
    return rows.flatMap((row) => {
      const botId = readColumn(row, 'bot_id')
      const bindingId = readColumn(row, 'binding_id')
      return botId === null || bindingId === null ? [] : [{ botId, bindingId }]
    })
  }

  /** Revoke chat records and queue retryable deletion of exact host session IDs in the same transaction. */
  stageChannelPurge(
    botId: string,
    bindingId: string,
    removeQueued: (chatIds: ReadonlySet<string>) => void
  ): string[] {
    return this.database.write((db) => {
      const chats = rowsOf(
        botChatSchema,
        db
          .prepare(`SELECT chat_json FROM bot_channel_chats
        WHERE bot_id = ? AND binding_id = ? AND json_extract(chat_json, '$.channel.outsider') IS NOT NULL`)
          .all(botId, bindingId),
        'chat_json'
      )
      const chatIds = new Set(chats.map(({ id }) => id))
      const saveSessionPurge = db.prepare(`INSERT OR IGNORE INTO bot_channel_session_purges
        (kind, subject_id) VALUES ('session', ?)`)
      const keepSessionIdentity = db.prepare(
        `INSERT OR IGNORE INTO bot_retired_channel_sessions (session_id, origin) VALUES (?, 'outsider')`
      )
      const retired = db.prepare(
        `SELECT session_id FROM bot_retired_channel_sessions WHERE bot_id = ? AND binding_id = ?`
      )
      for (const row of retired.all(botId, bindingId)) {
        const id = readColumn(row, 'session_id')
        if (id !== null) {
          saveSessionPurge.run(id)
        }
      }
      const itemIds: string[] = []
      for (const chat of chats) {
        if (chat.sessionId !== null) {
          keepSessionIdentity.run(chat.sessionId)
          saveSessionPurge.run(chat.sessionId)
        }
        itemIds.push(...this.redactOutsiderItems(chat.id))
        db.prepare(
          `DELETE FROM bot_waits WHERE bot_id = ? AND json_extract(wait_json, '$.chatId') = ?`
        ).run(botId, chat.id)
        db.prepare(
          `DELETE FROM bot_memory_proposals WHERE bot_id = ? AND json_extract(row_json, '$.chatId') = ?`
        ).run(botId, chat.id)
        db.prepare('DELETE FROM bot_workers WHERE bot_id = ? AND chat_id = ?').run(botId, chat.id)
        db.prepare('DELETE FROM bot_channel_chats WHERE id = ?').run(chat.id)
      }
      db.prepare(`UPDATE bot_retired_channel_sessions SET bot_id = NULL, binding_id = NULL, thread_id = NULL
        WHERE bot_id = ? AND binding_id = ?`).run(botId, bindingId)
      const saveItemPurge = db.prepare(`INSERT OR IGNORE INTO bot_channel_session_purges
        (kind, subject_id) VALUES ('item', ?)`)
      for (const id of itemIds) {
        saveItemPurge.run(id)
      }
      db.prepare('DELETE FROM bot_channel_receipts WHERE bot_id = ? AND binding_id = ?').run(
        botId,
        bindingId
      )
      removeQueued(chatIds)
      return itemIds
    })
  }

  private redactOutsiderItems(chatId: string): string[] {
    const db = this.database.connection()
    const at = this.now()
    // Preserve the number so a later item cannot reuse a journal entry's identity.
    const rows = db
      .prepare(`UPDATE bot_items SET status = 'canceled', updated_ms = ?, item_json =
      json_remove(json_set(item_json, '$.title', 'Removed channel item', '$.status', 'canceled',
        '$.chatId', NULL, '$.waitingOn', NULL, '$.question', NULL, '$.closeNote', NULL,
        '$.updatedAt', ?, '$.closedAt', COALESCE(json_extract(item_json, '$.closedAt'), ?)), '$.asker')
      WHERE json_extract(item_json, '$.chatId') = ? AND json_extract(item_json, '$.askedBy') = 'outsider'
      RETURNING id`)
      .all(at, at, at, chatId)
    const ids = rows.flatMap((row) => {
      const id = readColumn(row, 'id')
      return id === null ? [] : [id]
    })
    for (const id of ids) {
      db.prepare('DELETE FROM bot_item_activity WHERE item_id = ?').run(id)
      db.prepare('DELETE FROM bot_waits WHERE item_id = ?').run(id)
    }
    db.prepare(`UPDATE bot_items SET item_json = json_set(item_json, '$.chatId', NULL)
      WHERE json_extract(item_json, '$.chatId') = ?`).run(chatId)
    return ids
  }

  pendingChannelPurges(limit: number): BotChannelPurgeTarget[] {
    return this.database
      .connection()
      .prepare(`SELECT kind, subject_id FROM bot_channel_session_purges
      ORDER BY attempts, rowid LIMIT ?`)
      .all(limit)
      .flatMap((row) => {
        const id = readColumn(row, 'subject_id')
        const kind = readColumn(row, 'kind')
        return id !== null && (kind === 'session' || kind === 'item') ? [{ kind, id }] : []
      })
  }

  finishChannelPurge({ kind, id }: BotChannelPurgeTarget, succeeded: boolean): void {
    this.database.write((db) =>
      db
        .prepare(
          succeeded
            ? 'DELETE FROM bot_channel_session_purges WHERE kind = ? AND subject_id = ?'
            : 'UPDATE bot_channel_session_purges SET attempts = attempts + 1 WHERE kind = ? AND subject_id = ?'
        )
        .run(kind, id)
    )
  }
}
