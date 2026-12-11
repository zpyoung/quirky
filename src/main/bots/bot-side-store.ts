import { z } from 'zod'
import { avatarTargetSchema } from '../../shared/avatar/avatar-schema'
import { avatarTargetKey, type AvatarTarget } from '../../shared/avatar/avatar-types'
import { botDraftSchema } from '../../shared/bots/bot-schema'
import type { BotDraft, BotMemoryProposal, BotUsage } from '../../shared/bots/bot-types'
import { createTimeOrderedId } from '../time-ordered-id'
import type { BotDatabase } from './bot-database'

export function parseJson(text: unknown): unknown {
  if (typeof text !== 'string') {
    return undefined
  }
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function rowsOf<T>(schema: z.ZodType<T, unknown>, rows: unknown[], column: string): T[] {
  return rows.flatMap((row) => {
    if (typeof row !== 'object' || row === null) {
      return []
    }
    const parsed = schema.safeParse(parseJson(Reflect.get(row, column)))
    return parsed.success ? [parsed.data] : []
  })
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
  /** Lines a tidy-up filed into topic files or the archive, by topic, so Undo can take them out. */
  filed?: Record<string, string[]>
}

const memoryProposalSchema = z.object({
  id: z.string(),
  chatId: z.string(),
  at: z.number(),
  fact: z.string(),
  source: z.string()
})

const MAX_MEMORY_PROPOSALS = 100

/**
 * The records around a bot's work in `bots.db`: targets it started, usage, drafts, memory
 * history and settings such as pause-all and queued triggers.
 */
export class BotSideStore {
  constructor(
    protected readonly database: BotDatabase,
    protected readonly now: () => number = Date.now
  ) {}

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

  proposeMemory(
    botId: string,
    proposal: Pick<BotMemoryProposal, 'chatId' | 'fact' | 'source'>
  ): BotMemoryProposal | null {
    return this.database.write((db) => {
      if (
        db
          .prepare('SELECT 1 FROM bot_memory_proposals WHERE bot_id = ? LIMIT 1 OFFSET ?')
          .get(botId, MAX_MEMORY_PROPOSALS - 1) !== undefined
      ) {
        return null
      }
      const at = this.now()
      const row = { ...proposal, at, id: createTimeOrderedId('bmemprop_', at) }
      db.prepare('INSERT INTO bot_memory_proposals VALUES (?, ?, ?, ?)').run(
        row.id,
        botId,
        at,
        JSON.stringify(row)
      )
      return row
    })
  }

  listMemoryProposals(botId: string): BotMemoryProposal[] {
    return rowsOf(
      memoryProposalSchema,
      this.database
        .connection()
        .prepare(
          'SELECT row_json FROM bot_memory_proposals WHERE bot_id = ? ORDER BY at_ms DESC, id DESC'
        )
        .all(botId),
      'row_json'
    )
  }

  removeMemoryProposal(botId: string, id: string): void {
    this.database.write((db) =>
      db.prepare('DELETE FROM bot_memory_proposals WHERE bot_id = ? AND id = ?').run(botId, id)
    )
  }

  // PR channel: the last state seen per PR, and the session-message rate floor

  getPRSnapshot(prKey: string): unknown {
    const row = this.database
      .connection()
      .prepare('SELECT snapshot_json FROM bot_pr_snapshots WHERE pr_key = ?')
      .get(prKey)
    return typeof row === 'object' && row !== null
      ? parseJson(Reflect.get(row, 'snapshot_json'))
      : undefined
  }

  savePRSnapshot(prKey: string, snapshot: unknown): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_pr_snapshots (pr_key, snapshot_json, updated_ms) VALUES (?, ?, ?)
           ON CONFLICT(pr_key) DO UPDATE SET snapshot_json = excluded.snapshot_json,
             updated_ms = excluded.updated_ms`
        )
        .run(prKey, JSON.stringify(snapshot), this.now())
    )
  }

  /** Drops PR states not refreshed since `before` whose PR closed or merged. */
  prunePRSnapshots(before: number): void {
    this.database.write((db) =>
      db
        .prepare(
          `DELETE FROM bot_pr_snapshots WHERE updated_ms < ?
             AND json_extract(snapshot_json, '$.state') IN ('closed', 'merged')`
        )
        .run(before)
    )
  }

  /** When a bot last messaged this session, and which bot, or null. */
  lastSessionMessage(targetKey: string): { botId: string; at: number } | null {
    const row = this.database
      .connection()
      .prepare('SELECT bot_id, at_ms FROM bot_session_messages WHERE target_key = ?')
      .get(targetKey)
    if (typeof row !== 'object' || row === null) {
      return null
    }
    const botId = Reflect.get(row, 'bot_id')
    const at = Reflect.get(row, 'at_ms')
    return typeof botId === 'string' && typeof at === 'number' ? { botId, at } : null
  }

  recordSessionMessage(targetKey: string, botId: string, at: number): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO bot_session_messages (target_key, bot_id, at_ms) VALUES (?, ?, ?)
           ON CONFLICT(target_key) DO UPDATE SET bot_id = excluded.bot_id, at_ms = excluded.at_ms`
        )
        .run(targetKey, botId, at)
    )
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
  listSettings(prefix: string): { key: string; value: unknown }[] {
    return this.database
      .connection()
      .prepare('SELECT key, value_json FROM bot_settings WHERE substr(key, 1, length(?)) = ?')
      .all(prefix, prefix)
      .flatMap((row) => {
        if (
          row === null ||
          typeof row !== 'object' ||
          !('key' in row) ||
          typeof row.key !== 'string'
        ) {
          return []
        }
        return [{ key: row.key, value: parseJson(Reflect.get(row, 'value_json')) }]
      })
  }

  deleteSetting(key: string): void {
    this.database.write((db) => db.prepare('DELETE FROM bot_settings WHERE key = ?').run(key))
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
