-- What version 1.0.0 with store version 11 left on disk. Never edit it to match newer code.
-- What version 1.0.0 with store version 10 left on disk. Never edit it to match newer code.
CREATE TABLE resources (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  identity TEXT NOT NULL,
  source_json TEXT NOT NULL,
  user_json TEXT NOT NULL,
  provenance_json TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, guidance_json TEXT, pinned_at INTEGER, excerpt TEXT, visibility TEXT NOT NULL DEFAULT 'people', binding_revision INTEGER NOT NULL DEFAULT 1, source_revision TEXT, bound_at INTEGER NOT NULL DEFAULT 0, sighting TEXT, pin_position INTEGER, pin_shelf TEXT,
  PRIMARY KEY (host_id, project_key, id),
  UNIQUE (host_id, project_key, identity)
) STRICT;
CREATE TABLE receipts (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, operation_id)
) STRICT;
CREATE INDEX resources_listed
  ON resources(host_id, project_key, pinned_at IS NOT NULL DESC, created_at DESC, id DESC);
CREATE TABLE collections (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  UNIQUE (host_id, project_key, name)
) STRICT;
CREATE TABLE memberships (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  collection_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  purpose TEXT NOT NULL,
  label TEXT,
  note TEXT,
  position INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  UNIQUE (host_id, project_key, collection_id, resource_id),
  FOREIGN KEY (host_id, project_key, collection_id)
    REFERENCES collections(host_id, project_key, id) ON DELETE CASCADE,
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX memberships_in_order
  ON memberships(host_id, project_key, collection_id, position);
CREATE INDEX memberships_of_resource
  ON memberships(host_id, project_key, resource_id);
CREATE TABLE search_index (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  fields_json TEXT NOT NULL,
  folded TEXT NOT NULL,
  PRIMARY KEY (host_id, project_key, resource_id),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER resource_text_changed
AFTER UPDATE OF source_json, user_json, guidance_json ON resources BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND resource_id = NEW.id;
END;
CREATE TRIGGER membership_added AFTER INSERT ON memberships BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND resource_id = NEW.resource_id;
END;
CREATE TRIGGER membership_text_changed AFTER UPDATE OF purpose, label, note ON memberships BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND resource_id = NEW.resource_id;
END;
CREATE TRIGGER membership_removed AFTER DELETE ON memberships BEGIN
  DELETE FROM search_index
  WHERE host_id = OLD.host_id AND project_key = OLD.project_key AND resource_id = OLD.resource_id;
END;
CREATE TRIGGER collection_renamed AFTER UPDATE OF name ON collections BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND resource_id IN (
    SELECT resource_id FROM memberships
    WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND collection_id = NEW.id);
END;
CREATE TABLE associations (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  version INTEGER NOT NULL,
  resource_id TEXT,
  collection_id TEXT,
  target_host_id TEXT NOT NULL,
  target_namespace TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  target_name TEXT NOT NULL,
  purpose TEXT NOT NULL,
  note TEXT,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  CHECK ((resource_id IS NULL) <> (collection_id IS NULL)),
  UNIQUE (host_id, project_key, resource_id, target_kind, target_id, target_host_id,
    target_namespace),
  UNIQUE (host_id, project_key, collection_id, target_kind, target_id, target_host_id,
    target_namespace),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE,
  FOREIGN KEY (host_id, project_key, collection_id)
    REFERENCES collections(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX associations_of_target
  ON associations(host_id, project_key, target_kind, target_id, created_at, id);
CREATE VIEW resource_associations AS
  SELECT host_id, project_key, resource_id, id, NULL AS membership_id, target_host_id, target_kind,
    target_id, target_name, purpose, note, created_at
  FROM associations WHERE resource_id IS NOT NULL
  UNION ALL
  SELECT m.host_id, m.project_key, m.resource_id, a.id, m.id, a.target_host_id, a.target_kind,
    a.target_id, a.target_name, a.purpose, a.note, a.created_at
  FROM associations a JOIN memberships m ON m.host_id = a.host_id
    AND m.project_key = a.project_key AND m.collection_id = a.collection_id;
CREATE TRIGGER association_added AFTER INSERT ON associations BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND (
    resource_id = NEW.resource_id OR resource_id IN (
      SELECT resource_id FROM memberships WHERE host_id = NEW.host_id
        AND project_key = NEW.project_key AND collection_id = NEW.collection_id));
END;
CREATE TRIGGER association_text_changed
AFTER UPDATE OF target_name, purpose, note ON associations BEGIN
  DELETE FROM search_index
  WHERE host_id = NEW.host_id AND project_key = NEW.project_key AND (
    resource_id = NEW.resource_id OR resource_id IN (
      SELECT resource_id FROM memberships WHERE host_id = NEW.host_id
        AND project_key = NEW.project_key AND collection_id = NEW.collection_id));
END;
CREATE TRIGGER association_removed AFTER DELETE ON associations BEGIN
  DELETE FROM search_index
  WHERE host_id = OLD.host_id AND project_key = OLD.project_key AND (
    resource_id = OLD.resource_id OR resource_id IN (
      SELECT resource_id FROM memberships WHERE host_id = OLD.host_id
        AND project_key = OLD.project_key AND collection_id = OLD.collection_id));
END;
CREATE TABLE replaced_bindings (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  source_json TEXT NOT NULL,
  source_revision TEXT,
  bound_at INTEGER NOT NULL,
  replaced_at INTEGER NOT NULL,
  cause TEXT NOT NULL,
  PRIMARY KEY (host_id, project_key, resource_id, revision),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER replaced_binding_is_final BEFORE UPDATE ON replaced_bindings BEGIN
  SELECT RAISE(ABORT, 'a replaced binding never changes');
END;
CREATE TABLE resource_health (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  coverage TEXT NOT NULL,
  observed_revision TEXT,
  successor_json TEXT,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, resource_id),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE TABLE owner_notices (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  notice TEXT NOT NULL,
  PRIMARY KEY (host_id, project_key, resource_id),
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE TABLE provider_failures (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  plugin_key TEXT NOT NULL,
  failures INTEGER NOT NULL,
  retry_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, plugin_key)
) STRICT;
CREATE INDEX resources_pinned ON resources(host_id, project_key, pin_position)
  WHERE pin_position IS NOT NULL;
CREATE TABLE homes (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  last_outcome TEXT,
  next_step TEXT,
  note_revision INTEGER NOT NULL DEFAULT 1,
  note_edited_at INTEGER,
  pins_revision INTEGER NOT NULL DEFAULT 1,
  layout_json TEXT,
  PRIMARY KEY (host_id, project_key)
) STRICT;
CREATE TABLE starts (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  target TEXT NOT NULL CHECK (target IN ('task', 'investigation', 'loop', 'workstream')),
  summary TEXT NOT NULL,
  place_name TEXT NOT NULL,
  subject TEXT NOT NULL,
  payload TEXT,
  digest TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN
    ('draft', 'sending', 'unknown', 'opened', 'applied', 'refused', 'canceled')),
  sent_at INTEGER,
  reference TEXT,
  worker TEXT CHECK (worker IN ('pending', 'started', 'not_started', 'stopped', 'unknown')),
  prompt TEXT CHECK (prompt IN ('sent', 'missed', 'unconfirmed')),
  reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, preset_run_id TEXT, preset_step_id TEXT,
  PRIMARY KEY (host_id, project_key, id),
  UNIQUE (host_id, project_key, digest)
) STRICT;
CREATE INDEX starts_newest ON starts(host_id, project_key, created_at DESC, id DESC);
CREATE TABLE start_resources (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  start_id TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  binding_revision INTEGER NOT NULL,
  listed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (host_id, project_key, start_id, resource_id),
  FOREIGN KEY (host_id, project_key, start_id)
    REFERENCES starts(host_id, project_key, id) ON DELETE CASCADE,
  FOREIGN KEY (host_id, project_key, resource_id)
    REFERENCES resources(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX start_resources_of_resource
  ON start_resources(host_id, project_key, resource_id);
CREATE TABLE presets (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  definition TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id)
) STRICT;
CREATE TABLE preset_slots (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  preset_id TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  step_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('sending', 'unknown', 'held')),
  operation_id TEXT,
  start_id TEXT,
  binding_revision INTEGER,
  sent_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, preset_id, workspace_key, step_id),
  CHECK ((operation_id IS NULL) <> (start_id IS NULL))
) STRICT;
CREATE TABLE preset_runs (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  id TEXT NOT NULL,
  preset_id TEXT NOT NULL,
  preset_revision INTEGER NOT NULL,
  definition TEXT NOT NULL,
  workspace_key TEXT NOT NULL,
  workspace_name TEXT NOT NULL,
  digest TEXT NOT NULL,
  withdrawals INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  FOREIGN KEY (host_id, project_key, preset_id)
    REFERENCES presets(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX preset_runs_of_workspace
  ON preset_runs(host_id, project_key, preset_id, workspace_key, created_at);
CREATE TABLE preset_run_steps (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'sending', 'unknown', 'reused', 'opened',
    'shown', 'skipped', 'missing', 'failed', 'review', 'started', 'closed')),
  reason TEXT,
  binding_revision INTEGER,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, run_id, step_id),
  FOREIGN KEY (host_id, project_key, run_id)
    REFERENCES preset_runs(host_id, project_key, id) ON DELETE CASCADE
) STRICT;
INSERT INTO resources VALUES ('local', 'project:app', 'res_00000000-0000-4000-8000-00000000000a', 5, '["project-path","docs/plan.md"]', '{"kind":"project-path","identity":"[\"project-path\",\"docs/plan.md\"]","name":"docs/plan.md","path":"docs/plan.md"}', '{"label":"The plan"}', '{"savedFrom":"desktop"}', 3, 1790000000000, 1790000000000, '{"description":"Read before changing CI","assumption":null,"sourceRevision":"abc1234","author":"desktop","editedAt":1790000003000}', 1790000004000, 'We agreed on the July baseline', 'agents', 1, NULL, 1790000000000, NULL, 1, NULL);
INSERT INTO resources VALUES ('local', 'project:app', 'res_00000000-0000-4000-8000-00000000000b', 5, '["workspace-path","94757c2e38fcba3eda2a0461e903e5cd86283e3c249c8b70a888557e23bcd79c","src"]', '{"kind":"workspace-path","identity":"[\"workspace-path\",\"94757c2e38fcba3eda2a0461e903e5cd86283e3c249c8b70a888557e23bcd79c\",\"src\"]","name":"src","path":"src","workspaceKey":"worktree:repo-app::/work/app"}', '{"label":null}', '{"savedFrom":"desktop"}', 1, 1790000001000, 1790000001000, NULL, 1790000006000, NULL, 'people', 1, NULL, 1790000001000, NULL, 0, NULL);
INSERT INTO resources VALUES ('local', 'project:app', 'res_00000000-0000-4000-8000-00000000000c', 5, '["external-item","5b41362bc82b7f3d56edc5a306db22105707d01ff4819e26faef9724a2d406c9"]', '{"kind":"external-item","identity":"[\"external-item\",\"5b41362bc82b7f3d56edc5a306db22105707d01ff4819e26faef9724a2d406c9\"]","name":"Budget.numbers","item":"file","handle":"handle-1"}', '{"label":null}', '{"savedFrom":"desktop"}', 1, 1790000001500, 1790000001500, NULL, NULL, NULL, 'people', 1, NULL, 1790000001500, NULL, NULL, NULL);
INSERT INTO resources VALUES ('local', 'project:app', 'res_00000000-0000-4000-8000-00000000000d', 5, '["record","quirky.issues","decision","QRK-D1"]', '{"kind":"record","identity":"[\"record\",\"quirky.issues\",\"decision\",\"QRK-D1\"]","name":"QRK-D1 · Use SQLite","pluginKey":"quirky.issues","recordType":"decision","recordId":"QRK-D1","recordRevision":"3"}', '{"label":null}', '{"savedFrom":"desktop","capturedFrom":"record"}', 1, 1790000001600, 1790000001600, NULL, NULL, NULL, 'people', 1, '3', 1790000001600, NULL, NULL, NULL);
INSERT INTO receipts VALUES ('local', 'project:app', 'operation-save-1', '94a7abe21b96843570e13c1717ee4f8bf1ccd62166cbeea542e06de67aa10a41', 'res_00000000-0000-4000-8000-00000000000b', 'saved', 1790000001000);
INSERT INTO collections VALUES ('local', 'project:app', 'col_00000000-0000-4000-8000-000000000001', 'Costs', 2, 1790000002000, 1790000002000);
INSERT INTO memberships VALUES ('local', 'project:app', 'mem_00000000-0000-4000-8000-000000000001', 'col_00000000-0000-4000-8000-000000000001', 'res_00000000-0000-4000-8000-00000000000a', 'Why costs rose', NULL, NULL, 0, 1, 1790000002000, 1790000002000);
INSERT INTO associations VALUES ('local', 'project:app', 'lnk_00000000-0000-4000-8000-000000000001', 1, 'res_00000000-0000-4000-8000-00000000000a', NULL, 'local', 'quirky', 'project', 'project:app', 'App', 'House style', NULL, 1, 1790000005000, 1790000005000);
INSERT INTO homes VALUES ('local', 'project:app', 'Cutover done', 'Watch errors', 2, 1790000007000, 1, NULL);
INSERT INTO starts VALUES ('local', 'project:app', 'stt_00000000-0000-4000-8000-000000000001', 'task', 'Fix the login page', 'app', 'owner', NULL, '1c7a2f1c4b7f6f0de0e3f9a4e0c5f9f3b6d6d8b1a2c3d4e5f60718293a4b5c6d', 1790000608000, 'applied', 1790000008000, 'session-1', 'started', 'sent', NULL, 1790000007500, 1790000009000, NULL, NULL);
INSERT INTO start_resources VALUES ('local', 'project:app', 'stt_00000000-0000-4000-8000-000000000001', 'res_00000000-0000-4000-8000-00000000000a', 3, 1, 1);
INSERT INTO presets VALUES ('local', 'project:app', 'pst_00000000-0000-4000-8000-000000000001', 'Release review', '{"version":1,"steps":[{"kind":"terminal","id":"step_00000000-0000-4000-8000-000000000001","required":false,"profile":"default","title":"Server"}]}', 1, 1790000010000, 1790000010000);
INSERT INTO preset_slots VALUES ('local', 'project:app', 'pst_00000000-0000-4000-8000-000000000001', 'worktree:repo-app::/work/app', 'step_00000000-0000-4000-8000-000000000001', 'held', 'preset:00000000-0000-4000-8000-000000000001', NULL, NULL, 1790000011000, 1790000011000);
INSERT INTO preset_runs VALUES ('local', 'project:app', 'run_00000000-0000-4000-8000-000000000001', 'pst_00000000-0000-4000-8000-000000000001', 1, '{"version":1,"steps":[{"kind":"terminal","id":"step_00000000-0000-4000-8000-000000000001","required":false,"profile":"default","title":"Server"}]}', 'worktree:repo-app::/work/app', 'app', '2d8b3f2d5c8f7f1ef1f4f0b5f1d6f0f4c7e7e9c2b3d4e5f60718293a4b5c6d7e', 0, 1790000010500, 1790000011000);
INSERT INTO preset_run_steps VALUES ('local', 'project:app', 'run_00000000-0000-4000-8000-000000000001', 'step_00000000-0000-4000-8000-000000000001', 0, 'opened', NULL, NULL, 1790000011000);
PRAGMA user_version = 10;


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
