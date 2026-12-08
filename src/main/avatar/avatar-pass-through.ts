import type {
  AvatarPassThroughBaseline,
  AvatarPassThroughWeek
} from '../../shared/rpc-contract/avatar-params'
import { parseStoredJson, type AvatarDatabase } from './avatar-database'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
const BASELINE_WEEKS = 2
const BASELINE_KEY = 'passThroughBaseline'

// a table outside the versioned schema, so an older build opening avatar.db stays writable
const META_TABLE_SQL =
  'CREATE TABLE IF NOT EXISTS avatar_meta (key TEXT PRIMARY KEY, value_json TEXT NOT NULL)'

/** Monday 00:00 UTC of the week holding `at`. */
export function weekStartUtc(at: number): number {
  const day = new Date(at)
  day.setUTCHours(0, 0, 0, 0)
  const sinceMonday = (day.getUTCDay() + 6) % 7
  return day.getTime() - sinceMonday * 24 * 60 * 60 * 1000
}

function share(passed: number, settled: number): number | null {
  return passed + settled === 0 ? null : passed / (passed + settled)
}

/**
 * How much of what reached the avatar it passed to you rather than settled, by week. `passed`
 * counts the items in `passed` log rows and `settled` counts `settled-for-you` rows.
 */
export class AvatarPassThrough {
  constructor(
    private readonly database: AvatarDatabase,
    private readonly now: () => number = Date.now
  ) {}

  /** The last `weeks` UTC weeks, oldest first, the current partial week last. */
  weekly(weeks: number): AvatarPassThroughWeek[] {
    const count = Math.max(1, Math.floor(weeks))
    const currentWeek = weekStartUtc(this.now())
    return Array.from({ length: count }, (_unused, index) => {
      const start = currentWeek - (count - 1 - index) * WEEK_MS
      const counts = this.countBetween(start, start + WEEK_MS)
      return {
        weekStart: new Date(start).toISOString().slice(0, 10),
        ...counts,
        share: share(counts.passed, counts.settled)
      }
    })
  }

  /**
   * Stores the share over the two complete weeks before now, unless a baseline is already stored.
   * Returns the stored baseline, or null when the database can't be written.
   */
  recordBaselineOnce(): AvatarPassThroughBaseline | null {
    if (this.database.isReadOnly()) {
      return null
    }
    const existing = this.baseline()
    if (existing !== null) {
      return existing
    }
    const end = weekStartUtc(this.now())
    const counts = this.countBetween(end - BASELINE_WEEKS * WEEK_MS, end)
    const baseline: AvatarPassThroughBaseline = {
      weeks: BASELINE_WEEKS,
      ...counts,
      share: share(counts.passed, counts.settled),
      recordedAt: this.now()
    }
    this.database.write((db) => {
      db.exec(META_TABLE_SQL)
      db.prepare('INSERT OR IGNORE INTO avatar_meta (key, value_json) VALUES (?, ?)').run(
        BASELINE_KEY,
        JSON.stringify(baseline)
      )
    })
    return this.baseline()
  }

  baseline(): AvatarPassThroughBaseline | null {
    const db = this.database.connection()
    const table = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'avatar_meta'")
      .get()
    if (table === undefined) {
      return null
    }
    const row = db.prepare('SELECT value_json FROM avatar_meta WHERE key = ?').get(BASELINE_KEY)
    const text = row?.value_json
    return typeof text === 'string' ? baselineFrom(parseStoredJson(text)) : null
  }

  private countBetween(start: number, end: number): { passed: number; settled: number } {
    const row = this.database
      .connection()
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN kind = 'passed'
             THEN COALESCE(json_array_length(body_json, '$.itemIds'), 0) ELSE 0 END), 0) AS passed,
           COALESCE(SUM(CASE WHEN kind = 'settled-for-you' THEN 1 ELSE 0 END), 0) AS settled
         FROM avatar_log
         WHERE at_ms >= ? AND at_ms < ? AND kind IN ('passed', 'settled-for-you')`
      )
      .get(start, end)
    return { passed: Number(row?.passed ?? 0), settled: Number(row?.settled ?? 0) }
  }
}

function baselineFrom(value: unknown): AvatarPassThroughBaseline | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const weeks = Reflect.get(value, 'weeks')
  const passed = Reflect.get(value, 'passed')
  const settled = Reflect.get(value, 'settled')
  const recordedAt = Reflect.get(value, 'recordedAt')
  if (
    typeof weeks !== 'number' ||
    typeof passed !== 'number' ||
    typeof settled !== 'number' ||
    typeof recordedAt !== 'number'
  ) {
    return null
  }
  return { weeks, passed, settled, share: share(passed, settled), recordedAt }
}

/** Records the pass-through baseline at startup; a database that can't open leaves it for a later start. */
export function recordAvatarPassThroughBaseline(database: AvatarDatabase): void {
  try {
    new AvatarPassThrough(database).recordBaselineOnce()
  } catch (error) {
    console.warn('[avatar] could not record the pass-through baseline', error)
  }
}
