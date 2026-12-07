import { avatarDirectiveSchema } from '../../shared/avatar/avatar-schema'
import {
  AVATAR_DIRECTIVE_RETENTION_MS,
  type AvatarDirective,
  type AvatarTarget
} from '../../shared/avatar/avatar-types'
import { createTimeOrderedId } from '../time-ordered-id'
import { parseStoredJson, type AvatarDatabase } from './avatar-database'

function toDirective(row: Record<string, unknown> | undefined): AvatarDirective | null {
  if (row === undefined || typeof row.directive_json !== 'string') {
    return null
  }
  const parsed = avatarDirectiveSchema.safeParse(parseStoredJson(row.directive_json))
  return parsed.success ? parsed.data : null
}

/** Temporary directives from you, such as "pause billing-api until tomorrow". */
export class AvatarDirectiveStore {
  constructor(
    private readonly database: AvatarDatabase,
    private readonly now: () => number = Date.now
  ) {}

  add(input: { text: string; until: number | null; target: AvatarTarget | null }): AvatarDirective {
    const now = this.now()
    const directive: AvatarDirective = {
      id: createTimeOrderedId('adir_', now),
      text: input.text,
      target: input.target,
      until: input.until,
      createdAt: now,
      clearedAt: null
    }
    this.save(directive)
    return directive
  }

  /** Uncleared directives whose `until` hasn't passed, oldest first. */
  listActive(): AvatarDirective[] {
    return this.database
      .connection()
      .prepare(
        'SELECT directive_json FROM avatar_directives WHERE cleared_ms IS NULL AND (until_ms IS NULL OR until_ms > ?) ORDER BY rowid'
      )
      .all(this.now())
      .map(toDirective)
      .filter((directive): directive is AvatarDirective => directive !== null)
  }

  clear(id: string): AvatarDirective | null {
    return this.database.write((db) => {
      const current = toDirective(
        db.prepare('SELECT directive_json FROM avatar_directives WHERE id = ?').get(id)
      )
      if (current === null || current.clearedAt !== null) {
        return current
      }
      const cleared = { ...current, clearedAt: this.now() }
      this.save(cleared)
      return cleared
    })
  }

  /** Drops cleared directives and those 7 days past their `until`. Returns how many were dropped. */
  prune(): number {
    const cutoff = this.now() - AVATAR_DIRECTIVE_RETENTION_MS
    return this.database.write((db) =>
      Number(
        db
          .prepare(
            'DELETE FROM avatar_directives WHERE cleared_ms IS NOT NULL OR (until_ms IS NOT NULL AND until_ms < ?)'
          )
          .run(cutoff).changes
      )
    )
  }

  private save(directive: AvatarDirective): void {
    this.database.write((db) =>
      db
        .prepare(
          `INSERT INTO avatar_directives (id, directive_json, until_ms, cleared_ms) VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET directive_json = excluded.directive_json,
             until_ms = excluded.until_ms, cleared_ms = excluded.cleared_ms`
        )
        .run(directive.id, JSON.stringify(directive), directive.until, directive.clearedAt)
    )
  }
}
