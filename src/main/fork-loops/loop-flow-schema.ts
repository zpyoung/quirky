import type { LoopConfig } from '../../shared/fork-loops/loop-types'

/**
 * Version 3 keeps `config.flowQueries` out of `config_json`, which an older build parses strictly, and
 * the commit a loop is compared with, so that a restart or a checkpoint commit doesn't move it.
 */
export const LOOP_SCHEMA_V3_SQL = `
ALTER TABLE loops ADD COLUMN flow_queries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loops ADD COLUMN flow_baseline TEXT;
`

export function encodeFlowQueries({ flowQueries }: LoopConfig): number {
  return flowQueries ? 1 : 0
}
