import type { PauseReason } from '../../shared/fork-loops/loop-types'

/** The handoff policy and its pause reason, in columns of their own because older builds parse strictly. */
export const LOOP_HANDOFF_SCHEMA_SQL = `
ALTER TABLE loops ADD COLUMN handoff_json TEXT;
ALTER TABLE loops ADD COLUMN handoff_pause_reason TEXT;

CREATE TABLE handoffs (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  n INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  state TEXT NOT NULL,
  manifest_json TEXT NOT NULL,
  pane_key TEXT,
  unclosed_pane_key TEXT,
  steer_note_ids_json TEXT NOT NULL,
  PRIMARY KEY (loop_id, n, attempt)
);
`

const HANDOFF_PAUSE_REASON: PauseReason = 'handoff'

export function isHandoffPauseReason(reason: PauseReason | null): boolean {
  return reason === HANDOFF_PAUSE_REASON
}

export function encodeHandoffPauseReason(reason: PauseReason | null): PauseReason | null {
  return isHandoffPauseReason(reason) ? reason : null
}
