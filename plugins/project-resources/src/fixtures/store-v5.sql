-- What version 1.0.0 with store version 5 left on disk. Never edit it to match newer code.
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
  updated_at INTEGER NOT NULL, guidance_json TEXT, pinned_at INTEGER, excerpt TEXT, visibility TEXT NOT NULL DEFAULT 'people',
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
INSERT INTO resources VALUES ('local', 'project:app', 'res_00000000-0000-4000-8000-00000000000a', 4, '["project-path","docs/plan.md"]', '{"kind":"project-path","identity":"[\"project-path\",\"docs/plan.md\"]","name":"docs/plan.md","path":"docs/plan.md"}', '{"label":"The plan"}', '{"savedFrom":"desktop"}', 3, 1790000000000, 1790000000000, '{"description":"Read before changing CI","assumption":null,"sourceRevision":"abc1234","author":"desktop","editedAt":1790000003000}', 1790000004000, 'We agreed on the July baseline', 'agents');
INSERT INTO resources VALUES ('local', 'project:app', 'res_00000000-0000-4000-8000-00000000000b', 4, '["workspace-path","94757c2e38fcba3eda2a0461e903e5cd86283e3c249c8b70a888557e23bcd79c","src"]', '{"kind":"workspace-path","identity":"[\"workspace-path\",\"94757c2e38fcba3eda2a0461e903e5cd86283e3c249c8b70a888557e23bcd79c\",\"src\"]","name":"src","path":"src","workspaceKey":"worktree:repo-app::/work/app"}', '{"label":null}', '{"savedFrom":"desktop"}', 1, 1790000001000, 1790000001000, NULL, NULL, NULL, 'people');
INSERT INTO resources VALUES ('local', 'project:app', 'res_00000000-0000-4000-8000-00000000000c', 4, '["external-item","5b41362bc82b7f3d56edc5a306db22105707d01ff4819e26faef9724a2d406c9"]', '{"kind":"external-item","identity":"[\"external-item\",\"5b41362bc82b7f3d56edc5a306db22105707d01ff4819e26faef9724a2d406c9\"]","name":"Budget.numbers","item":"file","handle":"handle-1"}', '{"label":null}', '{"savedFrom":"desktop"}', 1, 1790000001500, 1790000001500, NULL, NULL, NULL, 'people');
INSERT INTO collections VALUES ('local', 'project:app', 'col_00000000-0000-4000-8000-000000000001', 'Costs', 2, 1790000002000, 1790000002000);
INSERT INTO memberships VALUES ('local', 'project:app', 'mem_00000000-0000-4000-8000-000000000001', 'col_00000000-0000-4000-8000-000000000001', 'res_00000000-0000-4000-8000-00000000000a', 'Why costs rose', NULL, NULL, 0, 1, 1790000002000, 1790000002000);
INSERT INTO receipts VALUES ('local', 'project:app', 'operation-save-1', '94a7abe21b96843570e13c1717ee4f8bf1ccd62166cbeea542e06de67aa10a41', 'res_00000000-0000-4000-8000-00000000000b', 'saved', 1790000001000);
PRAGMA user_version = 5;
