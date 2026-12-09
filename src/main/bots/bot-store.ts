import type { z } from 'zod'
import { avatarTargetSchema } from '../../shared/avatar/avatar-schema'
import { avatarTargetKey, type AvatarTarget } from '../../shared/avatar/avatar-types'
import {
  botChatSchema,
  botDefinitionSchema,
  botDraftSchema,
  botItemActivitySchema,
  botItemSchema,
  botWaitSchema
} from '../../shared/bots/bot-schema'
import {
  BOT_OPEN_ITEM_STATUSES,
  type BotChat,
  type BotDefinition,
  type BotDraft,
  type BotItem,
  type BotItemActivity,
  type BotUsage,
  type BotWait,
  type BotWaitState
} from '../../shared/bots/bot-types'
import { createTimeOrderedId } from '../time-ordered-id'
import type { BotDatabase } from './bot-database'

function parseJson(text: unknown): unknown {
  if (typeof text !== 'string') {
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function rowsOf<T>(schema: z.ZodType<T, unknown>, rows: unknown[], column: string): T[] {
  return rows.flatMap((row) => {
    if (typeof row !== 'object' || row === null) {
      return []
    }
    const parsed = schema.safeParse(parseJson(Reflect.get(row, column)))
    return parsed.success ? [parsed.data] : []
  })
}

function openStatusList(): string {
  return BOT_OPEN_ITEM_STATUSES.map((status) => `'${status}'`).join(', ')
}

/** One memory change Quirky made, kept outside the home so Undo can't be rewritten by a bot. */
export type BotMemoryHistoryRow = {
  id: string
  botId: string
  at: number
  kind: 'tidy-up' | 'remember' | 'forget' | 'undo' | 'owner'
  before: string
  after: string
  summary: string
  undone: boolean
}

/**
 * Every bot record in `bots.db`. Rows are JSON validated on read, so a row a newer build wrote
 * still loads with the fields this build knows, and a bad row is skipped rather than fatal.
 */
export class BotStore {
  constructor(
    private readonly database: BotDatabase,
    private readonly now: () => number = Date.now
  ) {}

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
      .prepare('SELECT chat_json FROM bot_chats WHERE id = ?')
      .get(id)
    return rowsOf(botChatSchema, row === undefined ? [] : [row], 'chat_json')[0] ?? null
  }

  chatBySession(sessionId: string): BotChat | null {
    const row = this.database
      .connection()
      .prepare('SELECT chat_json FROM bot_chats WHERE session_id = ?')
      .get(sessionId)
    return rowsOf(botChatSchema, row === undefined ? [] : [row], 'chat_json')[0] ?? null
  }

  /** A bot's chats, newest activity first. */
  listChats(botId: string, limit = 200): BotChat[] {
    return rowsOf(
      botChatSchema,
      this.database
        .connection()
        .prepare('SELECT chat_json FROM bot_chats WHERE bot_id = ? ORDER BY last_ms DESC LIMIT ?')
        .all(botId, limit),
      'chat_json'
    )
  }

  /** Every chat session any bot runs or ran, for the gate's registry. */
  listSessionChats(): BotChat[] {
    return rowsOf(
      botChatSchema,
      this.database
        .connection()
        .prepare('SELECT chat_json FROM bot_chats WHERE session_id IS NOT NULL')
        .all(),
      'chat_json'
    )
  }

  // items

  /** Opens an item with the bot's next number. */
  openItem(input: Pick<BotItem, 'botId' | 'title' | 'askedBy' | 'status' | 'chatId'>): BotItem {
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

  addActivity(itemId: string, kind: BotItemActivity['kind'], text: string): BotItemActivity {
    const activity: BotItemActivity = {
      id: createTimeOrderedId('bact_', this.now()),
      itemId,
      at: this.now(),
      kind,
      text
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

  // targets a bot started, which it may steer without holding

  touchTarget(botId: string, target: AvatarTarget): void {
    const at = this.now()
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_targets (bot_id, target_key, target_json, first_ms, last_ms) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(bot_id, target_key) DO UPDATE SET last_ms = excluded.last_ms`
        )
        .run(botId, avatarTargetKey(target), JSON.stringify(target), at, at)
    )
  }

  ownsTarget(botId: string, target: AvatarTarget): boolean {
    return (
      this.database
        .connection()
        .prepare('SELECT 1 FROM bot_targets WHERE bot_id = ? AND target_key = ?')
        .get(botId, avatarTargetKey(target)) !== undefined
    )
  }

  listTargets(botId: string): AvatarTarget[] {
    return rowsOf(
      avatarTargetSchema,
      this.database
        .connection()
        .prepare('SELECT target_json FROM bot_targets WHERE bot_id = ? ORDER BY last_ms DESC')
        .all(botId),
      'target_json'
    )
  }

  // usage

  addUsage(botId: string, delta: { turns?: number; wakes?: number }): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_usage (bot_id, turns, wakes, updated_ms) VALUES (?, ?, ?, ?)
           ON CONFLICT(bot_id) DO UPDATE SET turns = turns + excluded.turns,
             wakes = wakes + excluded.wakes, updated_ms = excluded.updated_ms`
        )
        .run(botId, delta.turns ?? 0, delta.wakes ?? 0, this.now())
    )
  }

  usage(botId: string): BotUsage {
    const row = this.database
      .connection()
      .prepare('SELECT turns, wakes, updated_ms FROM bot_usage WHERE bot_id = ?')
      .get(botId)
    const field = (name: string): number => {
      const value = typeof row === 'object' && row !== null ? Reflect.get(row, name) : 0
      return typeof value === 'number' ? value : 0
    }
    return { botId, turns: field('turns'), wakes: field('wakes'), updatedAt: field('updated_ms') }
  }

  // drafts

  saveDraft(draft: BotDraft): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_drafts (id, state, created_ms, draft_json) VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET state = excluded.state, draft_json = excluded.draft_json`
        )
        .run(draft.id, draft.state, draft.createdAt, JSON.stringify(draft))
    )
  }

  getDraft(id: string): BotDraft | null {
    const row = this.database
      .connection()
      .prepare('SELECT draft_json FROM bot_drafts WHERE id = ?')
      .get(id)
    return rowsOf(botDraftSchema, row === undefined ? [] : [row], 'draft_json')[0] ?? null
  }

  listPendingDrafts(): BotDraft[] {
    return rowsOf(
      botDraftSchema,
      this.database
        .connection()
        .prepare(`SELECT draft_json FROM bot_drafts WHERE state = 'pending' ORDER BY created_ms`)
        .all(),
      'draft_json'
    )
  }

  // memory history

  addMemoryHistory(row: Omit<BotMemoryHistoryRow, 'id' | 'at' | 'undone'>): BotMemoryHistoryRow {
    const at = this.now()
    const saved: BotMemoryHistoryRow = {
      ...row,
      id: createTimeOrderedId('bmem_', at),
      at,
      undone: false
    }
    this.saveMemoryHistory(saved)
    return saved
  }

  saveMemoryHistory(row: BotMemoryHistoryRow): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_memory_history (id, bot_id, at_ms, row_json) VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET row_json = excluded.row_json`
        )
        .run(row.id, row.botId, row.at, JSON.stringify(row))
    )
  }

  listMemoryHistory(botId: string, limit = 50): BotMemoryHistoryRow[] {
    const rows = this.database
      .connection()
      .prepare(
        'SELECT row_json FROM bot_memory_history WHERE bot_id = ? ORDER BY at_ms DESC LIMIT ?'
      )
      .all(botId, limit)
    return rows.flatMap((row) => {
      const parsed =
        typeof row === 'object' && row !== null ? parseJson(Reflect.get(row, 'row_json')) : null
      return isHistoryRow(parsed) ? [parsed] : []
    })
  }

  // settings: pause all, tidy-up state

  getSetting(key: string): unknown {
    const row = this.database
      .connection()
      .prepare('SELECT value_json FROM bot_settings WHERE key = ?')
      .get(key)
    return typeof row === 'object' && row !== null
      ? parseJson(Reflect.get(row, 'value_json'))
      : undefined
  }

  setSetting(key: string, value: unknown): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_settings (key, value_json) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`
        )
        .run(key, JSON.stringify(value))
    )
  }
}

function isHistoryRow(value: unknown): value is BotMemoryHistoryRow {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'id') === 'string' &&
    typeof Reflect.get(value, 'botId') === 'string' &&
    typeof Reflect.get(value, 'before') === 'string' &&
    typeof Reflect.get(value, 'after') === 'string'
  )
}
