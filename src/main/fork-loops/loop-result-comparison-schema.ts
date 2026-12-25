/** Trade-off readings of each checkpoint, and the result a person chose. */
export const LOOP_RESULT_COMPARISON_SCHEMA_SQL = `
ALTER TABLE checkpoints ADD COLUMN measures_json TEXT;

CREATE TABLE loop_checkpoint_choices (
  loop_id TEXT NOT NULL PRIMARY KEY REFERENCES loops(id),
  checkpoint_seq INTEGER NOT NULL,
  at INTEGER NOT NULL,
  by_kind TEXT NOT NULL
);
`
