import { workflowSchema } from '../src/schema.mjs'

export function upgradePrivateCopy(db) {
  db.exec(`BEGIN;
ALTER TABLE issues ADD COLUMN last_external_touch_at INTEGER;
ALTER TABLE issues ADD COLUMN status_changed_at INTEGER;
ALTER TABLE issues ADD COLUMN automation_depth INTEGER NOT NULL DEFAULT 0;
ALTER TABLE issues ADD COLUMN automation_origin_run_id TEXT;
ALTER TABLE issues ADD COLUMN automation_origin_step_id TEXT;
UPDATE issues SET last_external_touch_at = last_touched_at;
UPDATE issues SET status_changed_at = COALESCE(
  (SELECT MAX(at) FROM activity WHERE subject_uid = issues.uid AND type IN ('status', 'claim', 'undo')),
  created_at);


${workflowSchema}
PRAGMA user_version=2;
COMMIT;`)
}
