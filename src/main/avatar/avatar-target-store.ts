import {
  avatarTargetSchema,
  avatarTrackedWorkSchema,
  type AvatarTrackedWork
} from '../../shared/avatar/avatar-schema'
import {
  AVATAR_RESOLVED_ITEM_RETENTION_MS,
  avatarTargetKey,
  type AvatarTarget,
  type AvatarTargetRecord
} from '../../shared/avatar/avatar-types'
import { parseStoredJson, type AvatarDatabase } from './avatar-database'

function toRecord(row: Record<string, unknown> | undefined): AvatarTargetRecord | null {
  if (row === undefined || typeof row.target_json !== 'string') {
    return null
  }
  const target = avatarTargetSchema.safeParse(parseStoredJson(row.target_json))
  if (
    !target.success ||
    typeof row.target_key !== 'string' ||
    typeof row.first_ms !== 'number' ||
    typeof row.last_ms !== 'number'
  ) {
    return null
  }
  return {
    targetKey: row.target_key,
    target: target.data,
    firstAt: row.first_ms,
    lastAt: row.last_ms,
    active: row.active === 1
  }
}

/**
 * Targets the avatar started or steered. A row stays active, with no age limit, until its target
 * reaches a terminal state, so your later action on it reaches the avatar as `user-acted`.
 */
export class AvatarTargetStore {
  private readonly touchListeners = new Set<(record: AvatarTargetRecord) => void>()

  constructor(
    private readonly database: AvatarDatabase,
    private readonly now: () => number = Date.now
  ) {}

  /** Records that the avatar touched the target, reactivating it if it had ended. */
  touch(target: AvatarTarget): AvatarTargetRecord {
    const key = avatarTargetKey(target)
    const now = this.now()
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO avatar_targets (target_key, target_json, first_ms, last_ms, active) VALUES (?, ?, ?, ?, 1)
           ON CONFLICT(target_key) DO UPDATE SET target_json = excluded.target_json, last_ms = excluded.last_ms, active = 1`
        )
        .run(key, JSON.stringify(target), now, now)
    )
    const record = this.get(key) ?? {
      targetKey: key,
      target,
      firstAt: now,
      lastAt: now,
      active: true
    }
    for (const listener of this.touchListeners) {
      listener(record)
    }
    return record
  }

  /** Called after each touch, so your later actions can tell what the avatar touched in its current turn. */
  onTouch(listener: (record: AvatarTargetRecord) => void): () => void {
    this.touchListeners.add(listener)
    return () => this.touchListeners.delete(listener)
  }

  get(targetKey: string): AvatarTargetRecord | null {
    return toRecord(
      this.database
        .connection()
        .prepare('SELECT * FROM avatar_targets WHERE target_key = ?')
        .get(targetKey)
    )
  }

  /** The active row for this target, or null when the avatar never touched it or it has ended. */
  findActive(target: Pick<AvatarTarget, 'kind' | 'id' | 'hostId'>): AvatarTargetRecord | null {
    const record = this.get(avatarTargetKey(target))
    return record?.active === true ? record : null
  }

  /** Workspaces and automations the paired owner should offer updates for during this avatar lease. */
  trackedWork(hostId: string): AvatarTrackedWork[] {
    const rows = this.database
      .connection()
      .prepare(
        `SELECT target_json FROM avatar_targets
       WHERE active = 1 AND json_extract(target_json, '$.hostId') = ?
         AND json_extract(target_json, '$.kind') IN ('worktree', 'automation')`
      )
      .all(hostId)
    const targets: AvatarTrackedWork[] = []
    for (const row of rows) {
      if (typeof row.target_json !== 'string') {
        continue
      }
      const read = avatarTrackedWorkSchema.safeParse(parseStoredJson(row.target_json))
      if (read.success) {
        targets.push(read.data)
      }
    }
    return targets
  }

  /** The target reached a terminal state: stopped, completed, removed, closed or deleted. */
  deactivate(target: Pick<AvatarTarget, 'kind' | 'id' | 'hostId'>): void {
    this.database.write((db) =>
      db
        .prepare('UPDATE avatar_targets SET active = 0, last_ms = ? WHERE target_key = ?')
        .run(this.now(), avatarTargetKey(target))
    )
  }

  /** Drops ended targets untouched for 7 days. Returns how many were dropped. */
  prune(): number {
    const cutoff = this.now() - AVATAR_RESOLVED_ITEM_RETENTION_MS
    return this.database.write((db) =>
      Number(
        db.prepare('DELETE FROM avatar_targets WHERE active = 0 AND last_ms < ?').run(cutoff)
          .changes
      )
    )
  }
}
