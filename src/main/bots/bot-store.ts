import { BOT_TRIGGER_CHAT_PAGE_SIZE } from '../../shared/bots/bot-limits'
import type { BotReviewSnapshot, BotReviewSource } from '../../shared/bots/bot-review'
import {
  botChatSchema,
  botDefinitionSchema,
  botItemActivitySchema,
  botItemSchema,
  botWaitSchema
} from '../../shared/bots/bot-schema'
import {
  BOT_OPEN_ITEM_STATUSES,
  type BotChat,
  type BotDefinition,
  type BotItem,
  type BotItemActivity,
  type BotWait,
  type BotWaitState
} from '../../shared/bots/bot-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { BotWorkerStore } from './bot-worker-store'
import { rowsOf } from './bot-side-store'
import { BotWorkflowStore } from './bot-workflow-store'

export type { BotMemoryHistoryRow } from './bot-side-store'

function openStatusList(): string {
  return BOT_OPEN_ITEM_STATUSES.map((status) => `'${status}'`).join(', ')
}

/**
 * Every bot record in `bots.db`. Rows are JSON validated on read, so a row a newer build wrote
 * still loads with the fields this build knows, and a bad row is skipped rather than fatal.
 */
export class BotStore extends BotWorkerStore {
  /** Items a workflow step handed to a bot; they carry the step key and a delivery record. */
  readonly workflow = new BotWorkflowStore(this.database, this)

  // bots

  saveBot(bot: BotDefinition): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bots (id, bot_json, deleted_ms, updated_ms) VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET bot_json = excluded.bot_json,
             deleted_ms = excluded.deleted_ms, updated_ms = excluded.updated_ms`
        )
        .run(bot.id, JSON.stringify(bot), bot.deletedAt, bot.updatedAt)
    )
  }

  getBot(id: string): BotDefinition | null {
    const row = this.database.connection().prepare('SELECT bot_json FROM bots WHERE id = ?').get(id)
    return rowsOf(botDefinitionSchema, row === undefined ? [] : [row], 'bot_json')[0] ?? null
  }

  /** Bots not deleted, oldest first. */
  listBots(): BotDefinition[] {
    return rowsOf(
      botDefinitionSchema,
      this.database
        .connection()
        .prepare('SELECT bot_json FROM bots WHERE deleted_ms IS NULL ORDER BY id')
        .all(),
      'bot_json'
    )
  }

  // chats

  saveChat(chat: BotChat): void {
    if (chat.kind === 'review') {
      this.database.write((db) => {
        if (chat.sessionId !== null) {
          db.prepare(
            `INSERT OR IGNORE INTO bot_retired_channel_sessions (session_id, bot_id, origin)
             VALUES (?, ?, 'owner')`
          ).run(chat.sessionId, chat.botId)
        }
        db.prepare(
          `INSERT INTO bot_review_chats (id, bot_id, session_id, last_ms, chat_json)
           VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id,
             last_ms = excluded.last_ms, chat_json = excluded.chat_json`
        ).run(chat.id, chat.botId, chat.sessionId, chat.lastActiveAt, JSON.stringify(chat))
      })
      return
    }
    const channel = chat.channel
    if (channel !== undefined) {
      this.database.write((db) =>
        db
          .prepare(
            `INSERT INTO bot_channel_chats (id, bot_id, session_id, last_ms, chat_json, binding_id, thread_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id,
               last_ms = excluded.last_ms, chat_json = excluded.chat_json`
          )
          .run(
            chat.id,
            chat.botId,
            chat.sessionId,
            chat.lastActiveAt,
            JSON.stringify(chat),
            channel.bindingId,
            channel.threadId
          )
      )
      return
    }
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_chats (id, bot_id, session_id, last_ms, chat_json) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id,
             last_ms = excluded.last_ms, chat_json = excluded.chat_json`
        )
        .run(chat.id, chat.botId, chat.sessionId, chat.lastActiveAt, JSON.stringify(chat))
    )
  }

  getChat(id: string): BotChat | null {
    const row = this.database
      .connection()
      .prepare('SELECT chat_json FROM current_bot_chats WHERE id = ?')
      .get(id)
    return rowsOf(botChatSchema, row === undefined ? [] : [row], 'chat_json')[0] ?? null
  }

  chatBySession(sessionId: string): BotChat | null {
    const row = this.database
      .connection()
      .prepare('SELECT chat_json FROM current_bot_chats WHERE session_id = ?')
      .get(sessionId)
    return rowsOf(botChatSchema, row === undefined ? [] : [row], 'chat_json')[0] ?? null
  }

  chatByChannelThread(botId: string, bindingId: string, threadId: string): BotChat | null {
    const row = this.database
      .connection()
      .prepare(
        'SELECT chat_json FROM bot_channel_chats WHERE bot_id = ? AND binding_id = ? AND thread_id = ?'
      )
      .get(botId, bindingId, threadId)
    return rowsOf(botChatSchema, row === undefined ? [] : [row], 'chat_json')[0] ?? null
  }

  channelThreadIds(botId: string, bindingId: string): string[] {
    return this.database
      .connection()
      .prepare('SELECT thread_id FROM bot_channel_chats WHERE bot_id = ? AND binding_id = ?')
      .all(botId, bindingId)
      .flatMap((row) => {
        const id = typeof row === 'object' && row !== null ? Reflect.get(row, 'thread_id') : null
        return typeof id === 'string' ? [id] : []
      })
  }

  retireSession(chat: BotChat, channel = chat.channel): BotChat {
    const sessionId = chat.sessionId
    return this.database.write((db) => {
      if (sessionId !== null) {
        const outsider = chat.channel?.outsider != null ? chat.channel : undefined
        db.prepare(`INSERT OR IGNORE INTO bot_retired_channel_sessions
          (session_id, bot_id, binding_id, thread_id, origin) VALUES (?, ?, ?, ?, ?)`).run(
          sessionId,
          outsider === undefined ? null : chat.botId,
          outsider?.bindingId ?? null,
          outsider?.threadId ?? null,
          outsider === undefined ? 'owner' : 'outsider'
        )
      }
      const next = {
        ...chat,
        ...(channel === undefined ? {} : { channel }),
        lastSessionId: channel === chat.channel ? (sessionId ?? chat.lastSessionId) : undefined,
        sessionId: null,
        tabId: null
      }
      this.saveChat(next)
      return next
    })
  }

  listRetiredSessionIds(): string[] {
    return this.database
      .connection()
      .prepare('SELECT session_id FROM bot_retired_channel_sessions')
      .all()
      .flatMap((row) => {
        const id = typeof row === 'object' && row !== null ? Reflect.get(row, 'session_id') : null
        return typeof id === 'string' ? [id] : []
      })
  }

  enqueueChannelEvent(
    botId: string,
    bindingId: string,
    eventId: string,
    push: () => boolean
  ): 'queued' | 'duplicate' | 'full' {
    return this.database.write((db) => {
      if (
        db
          .prepare(
            'SELECT 1 FROM bot_channel_receipts WHERE bot_id = ? AND binding_id = ? AND event_id = ?'
          )
          .get(botId, bindingId, eventId) !== undefined
      ) {
        return 'duplicate'
      }
      if (!push()) {
        return 'full'
      }
      db.prepare('INSERT INTO bot_channel_receipts VALUES (?, ?, ?)').run(botId, bindingId, eventId)
      return 'queued'
    })
  }

  /** A bot's chats, newest activity first. */
  listChats(botId: string, limit = 200): BotChat[] {
    return rowsOf(
      botChatSchema,
      this.database
        .connection()
        .prepare(
          'SELECT chat_json FROM current_bot_chats WHERE bot_id = ? ORDER BY last_ms DESC LIMIT ?'
        )
        .all(botId, limit),
      'chat_json'
    )
  }

  getHomeChat(botId: string): BotChat | null {
    const row = this.database
      .connection()
      .prepare(
        `SELECT chat_json FROM bot_chats WHERE bot_id = ? AND json_extract(chat_json, '$.kind') = 'home'
       ORDER BY last_ms DESC, id DESC LIMIT 1`
      )
      .get(botId)
    return rowsOf(botChatSchema, row === undefined ? [] : [row], 'chat_json')[0] ?? null
  }

  listTriggerChatPage(botId: string, before: Pick<BotChat, 'lastActiveAt' | 'id'> | undefined) {
    const db = this.database.connection()
    const where = `WHERE bot_id = ? AND json_extract(chat_json, '$.kind') <> 'home'
      ${before === undefined ? '' : 'AND (last_ms < ? OR (last_ms = ? AND id < ?))'}`
    const params =
      before === undefined ? [botId] : [botId, before.lastActiveAt, before.lastActiveAt, before.id]
    const chats = rowsOf(
      botChatSchema,
      db
        .prepare(
          `SELECT chat_json FROM current_bot_chats ${where} ORDER BY last_ms DESC, id DESC LIMIT ?`
        )
        .all(...params, BOT_TRIGGER_CHAT_PAGE_SIZE),
      'chat_json'
    )
    const count = db
      .prepare(`SELECT count(*) AS count FROM current_bot_chats ${where}`)
      .get(...params)
    const total =
      typeof count === 'object' && count !== null ? Number(Reflect.get(count, 'count')) : 0
    const home = before === undefined ? this.getHomeChat(botId) : null
    const chatIds = chats.map(({ id }) => id)
    if (home !== null) {
      chatIds.push(home.id)
    }
    return {
      home,
      chats,
      workers: this.listChatWorkers(botId, chatIds),
      older: Math.max(0, total - chats.length)
    }
  }

  /** Every chat session any bot runs or ran, for the gate's registry. */
  listSessionChats(): BotChat[] {
    return rowsOf(
      botChatSchema,
      this.database
        .connection()
        .prepare('SELECT chat_json FROM current_bot_chats WHERE session_id IS NOT NULL')
        .all(),
      'chat_json'
    )
  }

  listIdleTriggerChats(before: number): BotChat[] {
    return rowsOf(
      botChatSchema,
      this.database
        .connection()
        .prepare(
          `SELECT chats.chat_json FROM current_bot_chats chats JOIN bots ON bots.id = chats.bot_id
         WHERE bots.deleted_ms IS NULL AND chats.session_id IS NOT NULL AND chats.last_ms <= ?
           AND json_extract(chats.chat_json, '$.kind') <> 'home' ORDER BY chats.last_ms`
        )
        .all(before),
      'chat_json'
    )
  }

  // items

  /** Opens an item with the bot's next number; `notes` join its activity in the same write. */
  openItem(
    input: Pick<
      BotItem,
      'botId' | 'title' | 'askedBy' | 'asker' | 'status' | 'chatId' | 'reviewSource' | 'prKey'
    >,
    notes: readonly string[] = []
  ): BotItem {
    return this.database.write((db) => {
      const at = this.now()
      const next = db
        .prepare('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM bot_items WHERE bot_id = ?')
        .get(input.botId)
      const number =
        typeof next === 'object' && next !== null && typeof Reflect.get(next, 'next') === 'number'
          ? Number(Reflect.get(next, 'next'))
          : 1
      const item: BotItem = {
        id: createTimeOrderedId('bitm_', at),
        number,
        waitingOn: null,
        question: null,
        turns: 0,
        rewakes: 0,
        cappedAt: null,
        closeNote: null,
        createdAt: at,
        updatedAt: at,
        closedAt: null,
        ...input
      }
      this.saveItem(item)
      this.addActivity(item.id, 'opened', item.title)
      for (const note of notes) {
        this.addActivity(item.id, 'note', note)
      }
      return item
    })
  }

  /** Persist the transition before handing it off to the chat engine. */
  recordReviewObservation(input: {
    key: string
    snapshot: BotReviewSnapshot
    item: BotItem | null
    opened?: { botId: string; title: string; reviewSource: BotReviewSource }
    activity?: string
  }): BotItem | null {
    return this.database.write(() => {
      const item =
        input.item ??
        (input.opened === undefined
          ? null
          : this.openItem({
              ...input.opened,
              askedBy: 'review',
              status: 'planned',
              chatId: null
            }))
      this.setSetting(input.key, { snapshot: input.snapshot, itemId: item?.id ?? null })
      if (item !== null && input.activity !== undefined) {
        this.addActivity(item.id, 'review-event', input.activity)
      }
      return item
    })
  }

  saveItem(item: BotItem): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_items (id, bot_id, number, status, updated_ms, item_json) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET status = excluded.status,
             updated_ms = excluded.updated_ms, item_json = excluded.item_json`
        )
        .run(item.id, item.botId, item.number, item.status, item.updatedAt, JSON.stringify(item))
    )
  }

  getItem(id: string): BotItem | null {
    const row = this.database
      .connection()
      .prepare('SELECT item_json FROM bot_items WHERE id = ?')
      .get(id)
    return rowsOf(botItemSchema, row === undefined ? [] : [row], 'item_json')[0] ?? null
  }

  listOpenItems(botId: string): BotItem[] {
    return rowsOf(
      botItemSchema,
      this.database
        .connection()
        .prepare(
          `SELECT item_json FROM bot_items WHERE bot_id = ? AND status IN (${openStatusList()}) ORDER BY number`
        )
        .all(botId),
      'item_json'
    )
  }

  /** The bot's open item that follows this PR, or null. Open items are few, so this scans them. */
  findOpenItemByPRKey(botId: string, prKey: string): BotItem | null {
    return this.listOpenItems(botId).find((item) => item.prKey === prKey) ?? null
  }

  /** A bot's newest items of any status, newest first. */
  listItems(botId: string, limit = 100): BotItem[] {
    return rowsOf(
      botItemSchema,
      this.database
        .connection()
        .prepare('SELECT item_json FROM bot_items WHERE bot_id = ? ORDER BY number DESC LIMIT ?')
        .all(botId, limit),
      'item_json'
    )
  }

  /** Waiting items of every bot, for the check-back pass. */
  listWaitingItems(): BotItem[] {
    return rowsOf(
      botItemSchema,
      this.database
        .connection()
        .prepare(`SELECT item_json FROM bot_items WHERE status = 'waiting'`)
        .all(),
      'item_json'
    )
  }

  addActivity(
    itemId: string,
    kind: BotItemActivity['kind'],
    text: string,
    settledItemId?: string
  ): BotItemActivity {
    const activity: BotItemActivity = {
      id: createTimeOrderedId('bact_', this.now()),
      itemId,
      at: this.now(),
      kind,
      text,
      ...(settledItemId === undefined ? {} : { settledItemId })
    }
    this.database.write((db) =>
      db
        .prepare('INSERT INTO bot_item_activity (item_id, at_ms, activity_json) VALUES (?, ?, ?)')
        .run(itemId, activity.at, JSON.stringify(activity))
    )
    return activity
  }

  listActivity(itemId: string): BotItemActivity[] {
    return rowsOf(
      botItemActivitySchema,
      this.database
        .connection()
        .prepare('SELECT activity_json FROM bot_item_activity WHERE item_id = ? ORDER BY seq')
        .all(itemId),
      'activity_json'
    )
  }

  // waits

  saveWait(wait: BotWait): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_waits (id, bot_id, item_id, state, due_ms, wait_json) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET state = excluded.state, due_ms = excluded.due_ms,
             wait_json = excluded.wait_json`
        )
        .run(wait.id, wait.botId, wait.itemId, wait.state, wait.dueAt, JSON.stringify(wait))
    )
  }

  getWait(id: string): BotWait | null {
    const row = this.database
      .connection()
      .prepare('SELECT wait_json FROM bot_waits WHERE id = ?')
      .get(id)
    return rowsOf(botWaitSchema, row === undefined ? [] : [row], 'wait_json')[0] ?? null
  }

  /** Pending waits due at or before `at`, oldest due first. */
  listDueWaits(at: number): BotWait[] {
    return rowsOf(
      botWaitSchema,
      this.database
        .connection()
        .prepare(
          `SELECT wait_json FROM bot_waits WHERE state = 'pending' AND due_ms <= ? ORDER BY due_ms`
        )
        .all(at),
      'wait_json'
    )
  }

  listPendingWaits(botId: string): BotWait[] {
    return rowsOf(
      botWaitSchema,
      this.database
        .connection()
        .prepare(
          `SELECT wait_json FROM bot_waits WHERE bot_id = ? AND state = 'pending' ORDER BY due_ms`
        )
        .all(botId),
      'wait_json'
    )
  }

  /** Waits of an item in any state, newest first. */
  listItemWaits(itemId: string): BotWait[] {
    return rowsOf(
      botWaitSchema,
      this.database
        .connection()
        .prepare('SELECT wait_json FROM bot_waits WHERE item_id = ? ORDER BY due_ms DESC')
        .all(itemId),
      'wait_json'
    )
  }

  /**
   * Moves a pending wait to `state` exactly once: false when it already left pending, so a wait
   * that two passes see never fires twice.
   */
  settleWait(id: string, state: Exclude<BotWaitState, 'pending'>): BotWait | null {
    return this.database.write(() => {
      const wait = this.getWait(id)
      if (wait === null || wait.state !== 'pending') {
        return null
      }
      const settled: BotWait = { ...wait, state, firedAt: this.now() }
      this.saveWait(settled)
      return settled
    })
  }
}
