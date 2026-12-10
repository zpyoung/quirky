import { inboxItemSchema } from '../../shared/avatar/avatar-schema'
import {
  AVATAR_ORIGINAL_TEXT_MAX,
  AVATAR_RESOLVED_ITEM_RETENTION_MS,
  type InboxItem,
  type InboxItemState
} from '../../shared/avatar/avatar-types'
import { parseStoredJson, type AvatarDatabase } from './avatar-database'

const SETTLED_ITEM_STATES: readonly InboxItemState[] = ['resolved', 'settled']

function toItem(row: Record<string, unknown> | undefined): InboxItem | null {
  if (row === undefined || typeof row.item_json !== 'string') {
    return null
  }
  const parsed = inboxItemSchema.safeParse(parseStoredJson(row.item_json))
  return parsed.success ? parsed.data : null
}

function items(rows: Record<string, unknown>[]): InboxItem[] {
  return rows.map(toItem).filter((item): item is InboxItem => item !== null)
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

/** Inbox items on the avatar host: held, batched, settled, delivered directly, or resolved. */
export class AvatarInboxStore {
  constructor(
    private readonly database: AvatarDatabase,
    private readonly now: () => number = Date.now
  ) {}

  /** Inserts or replaces an item whole. Original words are capped at 4000 characters. */
  save(item: InboxItem): InboxItem {
    const stored = { ...item, originalText: item.originalText.slice(0, AVATAR_ORIGINAL_TEXT_MAX) }
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO avatar_inbox_items (id, host_id, remote_item_id, state, deadline_ms, item_json)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET host_id = excluded.host_id, remote_item_id = excluded.remote_item_id,
             state = excluded.state, deadline_ms = excluded.deadline_ms, item_json = excluded.item_json`
        )
        .run(
          stored.id,
          stored.hostId,
          stored.remoteItemId,
          stored.state,
          stored.deadlineAt,
          JSON.stringify(stored)
        )
    )
    return stored
  }

  get(id: string): InboxItem | null {
    return toItem(
      this.database
        .connection()
        .prepare('SELECT item_json FROM avatar_inbox_items WHERE id = ?')
        .get(id)
    )
  }

  /** The mirrored copy of a paired host's item, for reconciling a replay by `remoteItemId`. */
  findRemote(hostId: string, remoteItemId: string): InboxItem | null {
    return toItem(
      this.database
        .connection()
        .prepare(
          'SELECT item_json FROM avatar_inbox_items WHERE host_id = ? AND remote_item_id = ?'
        )
        .get(hostId, remoteItemId)
    )
  }

  /** The newest item with this hold key in one of `states`, or null. */
  findByHoldKey(holdKey: string, states: readonly InboxItemState[]): InboxItem | null {
    if (states.length === 0) {
      return null
    }
    return toItem(
      this.database
        .connection()
        .prepare(
          `SELECT item_json FROM avatar_inbox_items
           WHERE json_extract(item_json, '$.holdKey') = ? AND state IN (${placeholders(states.length)})
           ORDER BY rowid DESC LIMIT 1`
        )
        .get(holdKey, ...states)
    )
  }

  /** Items in any of `states`, oldest first. */
  listByState(states: readonly InboxItemState[]): InboxItem[] {
    if (states.length === 0) {
      return []
    }
    return items(
      this.database
        .connection()
        .prepare(
          `SELECT item_json FROM avatar_inbox_items WHERE state IN (${placeholders(states.length)}) ORDER BY rowid`
        )
        .all(...states)
    )
  }

  /** Held items whose delivery deadline has passed, soonest deadline first. */
  listHeldPastDeadline(): InboxItem[] {
    return items(
      this.database
        .connection()
        .prepare(
          "SELECT item_json FROM avatar_inbox_items WHERE state = 'held' AND deadline_ms <= ? ORDER BY deadline_ms"
        )
        .all(this.now())
    )
  }

  /** Sets the state of the listed items that are in `from`, in one transaction. Returns the changed items. */
  transition(
    ids: readonly string[],
    from: readonly InboxItemState[],
    change: (item: InboxItem) => InboxItem
  ): InboxItem[] {
    return this.database.write(() => {
      const changed: InboxItem[] = []
      for (const id of ids) {
        const current = this.get(id)
        if (current === null || !from.includes(current.state)) {
          continue
        }
        changed.push(this.save({ ...change(current), updatedAt: this.now() }))
      }
      return changed
    })
  }

  deleteItems(ids: readonly string[]): void {
    this.database.write((db) => {
      const idsJson = JSON.stringify(ids)
      // Keep audit events and citations; their copied answers and batch summaries are not needed.
      db.prepare(
        `UPDATE avatar_log SET body_json = json_remove(body_json, '$.answer', '$.preview')
         WHERE json_extract(body_json, '$.itemId') IN (SELECT value FROM json_each(?))`
      ).run(idsJson)
      db.prepare(
        `UPDATE avatar_log SET body_json = json_remove(body_json, '$.summary')
         WHERE kind = 'passed' AND EXISTS (
           SELECT 1 FROM json_each(avatar_log.body_json, '$.itemIds') AS item
           WHERE item.value IN (SELECT value FROM json_each(?))
         )`
      ).run(idsJson)
      db.prepare(
        `UPDATE avatar_inbox_items SET item_json = json_set(item_json, '$.summary', NULL)
         WHERE id NOT IN (SELECT value FROM json_each(?)) AND EXISTS (
           SELECT 1 FROM avatar_inbox_items AS purged
           WHERE purged.id IN (SELECT value FROM json_each(?))
             AND json_extract(purged.item_json, '$.batchId') = json_extract(avatar_inbox_items.item_json, '$.batchId')
             AND json_extract(purged.item_json, '$.summary') = json_extract(avatar_inbox_items.item_json, '$.summary')
         )`
      ).run(idsJson, idsJson)
      const remove = db.prepare('DELETE FROM avatar_inbox_items WHERE id = ?')
      for (const id of ids) {
        remove.run(id)
      }
    })
  }

  /** Drops resolved and settled items not updated for 7 days. Returns how many were dropped. */
  prune(): number {
    const cutoff = this.now() - AVATAR_RESOLVED_ITEM_RETENTION_MS
    return this.database.write((db) =>
      Number(
        db
          .prepare(
            `DELETE FROM avatar_inbox_items
             WHERE state IN (${placeholders(SETTLED_ITEM_STATES.length)})
               AND json_extract(item_json, '$.updatedAt') < ?`
          )
          .run(...SETTLED_ITEM_STATES, cutoff).changes
      )
    )
  }
}
