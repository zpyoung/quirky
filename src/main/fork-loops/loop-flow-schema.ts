import type { LoopConfig } from '../../shared/fork-loops/loop-types'
import type Database from '../sqlite/sync-database'

/**
 * Version 3 keeps `config.flowQueries` out of `config_json`, which an older build parses strictly, and
 * the commit a loop is compared with, so that a restart or a checkpoint commit doesn't move it.
 */
export const LOOP_SCHEMA_V3_SQL = `
ALTER TABLE loops ADD COLUMN flow_queries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loops ADD COLUMN flow_baseline TEXT;
`

export function hasFlowColumns(db: Database.Database): boolean {
  return (
    db.prepare("SELECT 1 FROM pragma_table_info('loops') WHERE name = 'flow_queries'").get() !==
    undefined
  )
}

/** A build that numbered another change as version 3 left a file without these columns. */
export function addMissingFlowColumns(db: Database.Database, storedVersion: number): number {
  if (storedVersion === 3 && !hasFlowColumns(db)) {
    db.exec(LOOP_SCHEMA_V3_SQL)
  }
  return storedVersion
}

export function encodeFlowQueries({ flowQueries }: LoopConfig): number {
  return flowQueries ? 1 : 0
}
