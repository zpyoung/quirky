import { avatarCheckSchema } from '../../shared/avatar/avatar-schema'
import {
  AVATAR_CHECK_RETENTION_MS,
  type AvatarCheck,
  type AvatarCheckFacts,
  type AvatarTarget
} from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { parseStoredJson, type AvatarDatabase } from './avatar-database'

/** Records of the reads the avatar made, so a claim chip draws Quirky's facts rather than the avatar's words. */
export class AvatarCheckStore {
  constructor(
    private readonly database: AvatarDatabase,
    private readonly now: () => number = Date.now
  ) {}

  record(input: {
    sessionId: string
    turnId: string
    verb: string
    target: AvatarTarget | null
    facts: AvatarCheckFacts
  }): AvatarCheck {
    const at = this.now()
    const check: AvatarCheck = { id: createTimeOrderedId('chk_', at), ...input, at }
    this.database.write((db) =>
      db
        .prepare(
          'INSERT INTO avatar_checks (id, session_id, turn_id, at_ms, check_json) VALUES (?, ?, ?, ?, ?)'
        )
        .run(check.id, check.sessionId, check.turnId, check.at, JSON.stringify(check))
    )
    return check
  }

  get(id: string): AvatarCheck | null {
    const row = this.database
      .connection()
      .prepare('SELECT check_json FROM avatar_checks WHERE id = ?')
      .get(id)
    if (row === undefined || typeof row.check_json !== 'string') {
      return null
    }
    const parsed = avatarCheckSchema.safeParse(parseStoredJson(row.check_json))
    return parsed.success ? parsed.data : null
  }

  /** Drops checks older than 2 days. Returns how many were dropped. */
  prune(): number {
    const cutoff = this.now() - AVATAR_CHECK_RETENTION_MS
    return this.database.write((db) =>
      Number(db.prepare('DELETE FROM avatar_checks WHERE at_ms < ?').run(cutoff).changes)
    )
  }
}
