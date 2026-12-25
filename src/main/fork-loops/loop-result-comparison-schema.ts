/**
 * Trade-offs, their readings for each checkpoint, and the result a person chose. Trade-offs stay
 * out of `full_adaptive_json`, because builds that know rubrics but not trade-offs parse it strictly.
 */
export const LOOP_RESULT_COMPARISON_SCHEMA_SQL = `
ALTER TABLE checkpoints ADD COLUMN measures_json TEXT;
ALTER TABLE objective_revisions ADD COLUMN tradeoffs_json TEXT;

CREATE TABLE loop_checkpoint_choices (
  loop_id TEXT NOT NULL PRIMARY KEY REFERENCES loops(id),
  checkpoint_seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  by_kind TEXT NOT NULL
);
`
