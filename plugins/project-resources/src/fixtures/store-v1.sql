-- What version 1.0.0 with store version 1 left on disk. Never edit it to match newer code.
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
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, id),
  UNIQUE (host_id, project_key, identity)
) STRICT;
CREATE INDEX resources_newest
  ON resources(host_id, project_key, created_at DESC, id DESC);

CREATE TABLE receipts (
  host_id TEXT NOT NULL,
  project_key TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (host_id, project_key, operation_id)
) STRICT;
INSERT INTO resources VALUES ('local', 'project:app', 'res_00000000-0000-4000-8000-00000000000a', 1, '["url","https://example.com/guide"]',
  '{"kind":"link","identity":"[\"url\",\"https://example.com/guide\"]","name":"example.com/guide","url":"https://example.com/guide"}',
  '{"label":"Team guide"}', '{"savedFrom":"desktop"}', 2, 1790000000000, 1790000005000);
INSERT INTO resources VALUES ('local', 'project:app', 'res_00000000-0000-4000-8000-00000000000b', 1, '["url","https://example.com/plan"]',
  '{"kind":"link","identity":"[\"url\",\"https://example.com/plan\"]","name":"example.com/plan","url":"https://example.com/plan"}',
  '{"label":null}', '{"savedFrom":"desktop"}', 1, 1790000001000, 1790000001000);
INSERT INTO resources VALUES ('local', 'folder:notes', 'res_00000000-0000-4000-8000-00000000000d', 1, '["url","https://example.com/guide"]',
  '{"kind":"link","identity":"[\"url\",\"https://example.com/guide\"]","name":"example.com/guide","url":"https://example.com/guide"}',
  '{"label":null}', '{"savedFrom":"desktop"}', 1, 1790000000000, 1790000000000);
INSERT INTO receipts VALUES ('local', 'project:app', 'operation-save-1',
  'f92d5f63eb35776e66103b5674acc7362887c093187325a7ae9827ce5da6f8c9', 'res_00000000-0000-4000-8000-00000000000a', 'saved', 1790000000000);
INSERT INTO receipts VALUES ('local', 'project:app', 'operation-unlink-1',
  '9097113d5e221e3525c2a8300f5922aba531db7a6c47312e900ea3929f1b81cb', 'res_00000000-0000-4000-8000-00000000000c', 'unlinked', 1790000002000);
PRAGMA user_version = 1;
