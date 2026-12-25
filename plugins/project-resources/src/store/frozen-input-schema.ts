/**
 * Exact copies that Loops and Pipelines can be given, and who opened them. `body` is empty once a
 * copy is deleted or expired, and its digests stay as evidence.
 */
export const INPUTS_V11 = `
-- No foreign key to the resource, because removing a bookmark must not remove what was copied.
CREATE TABLE frozen_inputs (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  binding_revision INTEGER NOT NULL,
  label TEXT NOT NULL,
  source_json TEXT NOT NULL,
  revision TEXT NOT NULL,
  digest TEXT NOT NULL,
  salt TEXT NOT NULL,
  content_digest TEXT NOT NULL,
  body TEXT,
  characters INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('kept', 'expired', 'deleted')),
  withdrawn_at INTEGER,
  withdrawals INTEGER NOT NULL,
  captured_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  CHECK ((state = 'kept') = (body IS NOT NULL))
) STRICT;
CREATE INDEX frozen_inputs_by_resource ON frozen_inputs(host_id, project_key, resource_id);

CREATE TABLE frozen_input_uses (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  input_id TEXT NOT NULL,
  consumer TEXT NOT NULL,
  kind TEXT NOT NULL,
  place_id TEXT NOT NULL,
  name TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, input_id, consumer, kind, place_id),
  FOREIGN KEY (host_id, project_key, input_id)
    REFERENCES frozen_inputs(host_id, project_key, id) ON DELETE CASCADE
) STRICT;

CREATE TRIGGER inputs_kept_to_people AFTER UPDATE OF visibility ON resources
WHEN NEW.visibility = 'people' BEGIN
  UPDATE frozen_inputs SET withdrawn_at = unixepoch() * 1000
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND resource_id = NEW.id
    AND withdrawn_at IS NULL;
END;
`
