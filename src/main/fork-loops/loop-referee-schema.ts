/** The referee's settings, in a column of their own because older builds parse strictly. */
export const LOOP_REFEREE_SCHEMA_SQL = `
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
