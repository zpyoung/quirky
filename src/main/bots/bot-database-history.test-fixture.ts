import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import Database from '../sqlite/sync-database'
import { BOT_SCHEMA_MIGRATIONS, BOTS_DIRECTORY } from './bot-database'

/**
 * Writes `bots.db` under `directory` as an earlier build left it: the given ladder steps applied in
 * order and `version` stamped, with `seed` writing that build's rows first.
 */
export function historicalBotDatabase(
  directory: string,
  steps: readonly number[],
  version: number,
  seed?: (db: Database.Database) => void
): void {
  const folder = join(directory, BOTS_DIRECTORY)
  mkdirSync(folder, { recursive: true })
  const db = new Database(join(folder, 'bots.db'))
  try {
    for (const step of steps) {
      db.exec(BOT_SCHEMA_MIGRATIONS[step - 1])
    }
    seed?.(db)
    db.pragma(`user_version = ${version}`)
  } finally {
    db.close()
  }
}

/** Released builds through 2026.1212: schema 7. */
export const RELEASED_V7 = [1, 2, 3, 4, 5, 6, 7]
/** Released 2026.1213: schema 8 with the workflow item columns. */
export const RELEASED_V8 = [...RELEASED_V7, 8]
/** Mercury preview builds stamped 8: durable deliveries in place of the workflow columns. */
export const PREVIEW_V8 = [...RELEASED_V7, 9]
/** Mercury preview builds stamped 9: deliveries and assignments. */
export const PREVIEW_V9 = [...RELEASED_V7, 9, 10]
