import type { AdaptiveLoopConfig, LoopTradeoffs } from '../../shared/fork-loops/adaptive-objective'
import type { PauseReason } from '../../shared/fork-loops/loop-types'
import { isCheckpointPauseReason } from './loop-checkpoint-schema'
import { isHandoffPauseReason } from './loop-handoff-schema'

/**
 * Version 2 keeps objectives out of `config_json` and new pause reasons out of `pause_reason`: an
 * older build parses both strictly, and one unknown value would stop it listing any loop at all.
 */
export const LOOP_SCHEMA_V2_SQL = `
ALTER TABLE loops ADD COLUMN objective_revision INTEGER;
ALTER TABLE loops ADD COLUMN adaptive_pause_reason TEXT;
ALTER TABLE loops ADD COLUMN reviewed_hits_through INTEGER NOT NULL DEFAULT 0;
ALTER TABLE iterations ADD COLUMN queue_claim TEXT;
ALTER TABLE queue_items ADD COLUMN claim INTEGER NOT NULL DEFAULT 0;

CREATE TABLE objective_revisions (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  revision INTEGER NOT NULL,
  adaptive_json TEXT NOT NULL,
  since_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (loop_id, revision)
);

CREATE TABLE observations (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  round INTEGER NOT NULL,
  at INTEGER NOT NULL,
  iteration_n INTEGER,
  iteration_attempt INTEGER,
  scope TEXT NOT NULL,
  objective_revision INTEGER NOT NULL,
  signal_id TEXT NOT NULL,
  source_json TEXT NOT NULL,
  input TEXT,
  value_json TEXT NOT NULL,
  reliability TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  output_tail TEXT,
  PRIMARY KEY (loop_id, seq)
);

CREATE TABLE objective_decisions (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  explanation_json TEXT NOT NULL,
  basis_json TEXT NOT NULL,
  PRIMARY KEY (loop_id, seq)
);
`

/** The whole goal of an `objective_revisions` row, put together from its three columns. */
export const STORED_GOAL = `CASE WHEN tradeoffs_json IS NULL
  THEN COALESCE(full_adaptive_json, adaptive_json)
  ELSE json_set(COALESCE(full_adaptive_json, adaptive_json), '$.objective.tradeoffs',
    json(tradeoffs_json)) END`

export const OBJECTIVE_READ_COLUMNS = `objective_revision, reviewed_hits_through,
  (SELECT ${STORED_GOAL} FROM objective_revisions AS r
    WHERE r.loop_id = loops.id AND r.revision = loops.objective_revision) AS adaptive_json,
  (SELECT since_json FROM objective_revisions AS r
    WHERE r.loop_id = loops.id AND r.revision = loops.objective_revision) AS since_json`

export function splitTradeoffs(adaptive: AdaptiveLoopConfig): {
  goal: AdaptiveLoopConfig
  tradeoffs: LoopTradeoffs | null
} {
  const { objective } = adaptive
  if (objective.kind !== 'improve' || !objective.tradeoffs) {
    return { goal: adaptive, tradeoffs: null }
  }
  const { tradeoffs, ...rest } = objective
  return { goal: { ...adaptive, objective: rest }, tradeoffs }
}

/** The nearest goal a build without rubrics or trade-offs can parse; such a build only lists it. */
export function readableByOlderBuilds(whole: AdaptiveLoopConfig): AdaptiveLoopConfig {
  const adaptive = splitTradeoffs(whole).goal
  const { objective } = adaptive
  if (objective.kind === 'improve' && objective.comparison) {
    const { comparison: _comparison, ...rest } = objective
    return { ...adaptive, objective: rest }
  }
  if (objective.kind !== 'complete' || objective.signals.every((s) => s.probe.kind !== 'rubric')) {
    return adaptive
  }
  const signals = objective.signals.map((signal) =>
    signal.probe.kind === 'rubric'
      ? {
          ...signal,
          probe: { kind: 'evaluator' as const, condition: 'Judged by a rubric in a newer Quirky' }
        }
      : signal
  )
  return { ...adaptive, objective: { ...objective, signals } }
}

const ADAPTIVE_PAUSE_REASON: PauseReason = 'measurement-unavailable'

/** What `pause_reason` holds: a reason every build knows, the nearest one for a newer pause. */
export function encodePauseReason(reason: PauseReason | null): PauseReason | null {
  if (isCheckpointPauseReason(reason)) {
    return 'no-progress'
  }
  return reason === ADAPTIVE_PAUSE_REASON || isHandoffPauseReason(reason) ? 'unverifiable' : reason
}

export function encodeAdaptivePauseReason(reason: PauseReason | null): PauseReason | null {
  return reason === ADAPTIVE_PAUSE_REASON ? reason : null
}
