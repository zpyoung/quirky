import type { PauseReason } from '../../shared/fork-loops/loop-types'

/**
 * Version 3 keeps the checkpoint policy and its pause reason in columns of their own, for the same
 * reason version 2 did: an older build parses the shared ones strictly.
 */
export const LOOP_SCHEMA_V3_SQL = `
ALTER TABLE loops ADD COLUMN checkpoints_json TEXT;
ALTER TABLE loops ADD COLUMN checkpoint_pause_reason TEXT;
ALTER TABLE loops ADD COLUMN restore_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE loops ADD COLUMN explored_through INTEGER NOT NULL DEFAULT 0;

CREATE TABLE checkpoints (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  epoch INTEGER NOT NULL,
  objective_revision INTEGER NOT NULL,
  scope TEXT NOT NULL,
  iteration_json TEXT NOT NULL,
  input TEXT,
  after_step INTEGER NOT NULL,
  after_effect INTEGER NOT NULL,
  parent_seq INTEGER,
  restored_from INTEGER,
  tree_json TEXT,
  outputs_json TEXT,
  metrics_json TEXT,
  standing TEXT NOT NULL,
  leads INTEGER NOT NULL,
  eligible INTEGER NOT NULL,
  ineligible_reason TEXT,
  withdrawn_reason TEXT,
  evidence_json TEXT NOT NULL,
  unmet_json TEXT NOT NULL,
  cost_json TEXT NOT NULL,
  unsaved_reason TEXT,
  released_at INTEGER,
  PRIMARY KEY (loop_id, seq)
);

CREATE TABLE workspace_steps (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT,
  others_json TEXT NOT NULL,
  saved_json TEXT NOT NULL,
  only_json TEXT,
  PRIMARY KEY (loop_id, seq)
);

CREATE TABLE restores (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  checkpoint_seq INTEGER NOT NULL,
  source TEXT NOT NULL,
  state TEXT NOT NULL,
  at INTEGER NOT NULL,
  ended_at INTEGER,
  iteration_json TEXT NOT NULL,
  changes_json TEXT NOT NULL,
  reason TEXT,
  differs_json TEXT NOT NULL,
  diff TEXT,
  PRIMARY KEY (loop_id, seq)
);

CREATE TABLE external_effects (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  iteration_json TEXT NOT NULL,
  kind TEXT NOT NULL,
  description TEXT NOT NULL,
  PRIMARY KEY (loop_id, seq)
);
`

export const CHECKPOINT_READ_COLUMNS = 'restore_epoch, explored_through'

const CHECKPOINT_PAUSE_REASON: PauseReason = 'checkpoint-recovery'

export function isCheckpointPauseReason(reason: PauseReason | null): boolean {
  return reason === CHECKPOINT_PAUSE_REASON
}

export function encodeCheckpointPauseReason(reason: PauseReason | null): PauseReason | null {
  return isCheckpointPauseReason(reason) ? reason : null
}
