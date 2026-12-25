/** Version 5 keeps the referee's settings in a column of their own, as 2 to 4 did for theirs. */
export const LOOP_SCHEMA_V5_SQL = `
ALTER TABLE loops ADD COLUMN referee_json TEXT;

CREATE TABLE referee_advice (
  loop_id TEXT NOT NULL REFERENCES loops(id),
  seq INTEGER NOT NULL,
  n INTEGER NOT NULL,
  attempt INTEGER NOT NULL,
  record_json TEXT NOT NULL,
  PRIMARY KEY (loop_id, seq)
);
`
