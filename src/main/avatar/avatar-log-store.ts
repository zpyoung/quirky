import { avatarLogEntrySchema } from '../../shared/avatar/avatar-schema'
import {
  AVATAR_LOG_BODY_MAX_BYTES,
  AVATAR_LOG_READ_LIMIT_MAX,
  AVATAR_LOG_RETENTION_MS,
  AVATAR_SEED_LOG_MAX,
  AVATAR_SEED_LOG_WINDOW_MS,
  type AvatarLogEntry,
  type AvatarLogKind,
  type AvatarTarget
} from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { parseStoredJson, type AvatarDatabase } from './avatar-database'

const BODY_PREVIEW_CHARS = 2000
const UNRESOLVED_ITEM_STATES = "('direct', 'held', 'batched', 'delivered-direct')"

export type AvatarLogAppend = {
  kind: AvatarLogKind
  target: AvatarTarget | null
  /** Cite an inbox item as `itemId` and a rule as `ruleId`, so retention keeps the entry while they live. */
  body: Record<string, unknown>
}

function boundedBody(body: Record<string, unknown>): Record<string, unknown> {
  const text = JSON.stringify(body)
  if (Buffer.byteLength(text, 'utf8') <= AVATAR_LOG_BODY_MAX_BYTES) {
    return body
  }
  return {
    truncated: true,
    ...(typeof body.itemId === 'string' ? { itemId: body.itemId } : {}),
    ...(typeof body.ruleId === 'string' ? { ruleId: body.ruleId } : {}),
    ...(body.answer === undefined
      ? { preview: text.slice(0, BODY_PREVIEW_CHARS) }
      : {
          answer: {
            truncated: true,
            preview: (JSON.stringify(body.answer) ?? '').slice(0, BODY_PREVIEW_CHARS)
          }
        })
  }
}

function toEntry(row: Record<string, unknown>): AvatarLogEntry | null {
  const parsed = avatarLogEntrySchema.safeParse({
    seq: row.seq,
    id: row.id,
    at: row.at_ms,
    kind: row.kind,
    target: typeof row.target_json === 'string' ? parseStoredJson(row.target_json) : null,
    body: typeof row.body_json === 'string' ? parseStoredJson(row.body_json) : undefined
  })
  return parsed.success ? parsed.data : null
}

function entries(rows: Record<string, unknown>[]): AvatarLogEntry[] {
  return rows.map(toEntry).filter((entry): entry is AvatarLogEntry => entry !== null)
}

/** The avatar's durable log: what happened, what it did, and what it was told, oldest first. */
export class AvatarLogStore {
  private readonly listeners = new Set<(entry: AvatarLogEntry) => void>()

  constructor(
    private readonly database: AvatarDatabase,
    private readonly now: () => number = Date.now
  ) {}

  /** Appends one entry. A body over 8 KB is replaced by a bounded preview that keeps its citations. */
  append(input: AvatarLogAppend): AvatarLogEntry {
    const at = this.now()
    const id = createTimeOrderedId('alog_', at)
    const body = boundedBody(input.body)
    const entry = this.database.write((db) => {
      const result = db
        .prepare(
          'INSERT INTO avatar_log (id, at_ms, kind, target_json, body_json) VALUES (?, ?, ?, ?, ?)'
        )
        .run(
          id,
          at,
          input.kind,
          input.target === null ? null : JSON.stringify(input.target),
          JSON.stringify(body)
        )
      return {
        seq: Number(result.lastInsertRowid),
        id,
        at,
        kind: input.kind,
        target: input.target,
        body
      }
    })
    for (const listener of this.listeners) {
      try {
        listener(entry)
      } catch (error) {
        console.warn('[avatar] a log listener failed', { error: String(error) })
      }
    }
    return entry
  }

  /** Watches newly appended entries; returns the unsubscribe. */
  onAppend(listener: (entry: AvatarLogEntry) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The newest `limit` entries at or after `since`, returned oldest first. */
  list(options: { since?: number; limit?: number } = {}): AvatarLogEntry[] {
    const limit = Math.min(
      Math.max(options.limit ?? AVATAR_LOG_READ_LIMIT_MAX, 1),
      AVATAR_LOG_READ_LIMIT_MAX
    )
    const rows = this.database
      .connection()
      .prepare(
        'SELECT seq, id, at_ms, kind, target_json, body_json FROM avatar_log WHERE at_ms >= ? ORDER BY seq DESC LIMIT ?'
      )
      .all(options.since ?? 0, limit)
    return entries(rows).toReversed()
  }

  /** The seed's window: the last 24 hours, at most 200 entries. */
  recentForSeed(): AvatarLogEntry[] {
    return this.list({ since: this.now() - AVATAR_SEED_LOG_WINDOW_MS, limit: AVATAR_SEED_LOG_MAX })
  }

  /**
   * Drops entries older than 30 days, except those citing an unresolved item or an active rule.
   * Returns how many were dropped.
   */
  prune(): number {
    const cutoff = this.now() - AVATAR_LOG_RETENTION_MS
    return this.database.write((db) =>
      Number(
        db
          .prepare(
            `DELETE FROM avatar_log WHERE at_ms < ?
              AND COALESCE(json_extract(body_json, '$.itemId'), '') NOT IN
                (SELECT id FROM avatar_inbox_items WHERE state IN ${UNRESOLVED_ITEM_STATES})
              AND COALESCE(json_extract(body_json, '$.ruleId'), '') NOT IN
                (SELECT id FROM avatar_rules WHERE state = 'active')`
          )
          .run(cutoff).changes
      )
    )
  }
}
