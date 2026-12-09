import type { OrchestrationDb } from '../orchestration-db'

export function migrateV47(this: OrchestrationDb, current: number): void {
  if (current >= 47) {
    return
  }
  if (!this.hasColumn('dispatch_contexts', 'follow_up_of')) {
    this.db.exec(`
      ALTER TABLE dispatch_contexts ADD COLUMN follow_up_of TEXT
        REFERENCES dispatch_contexts(id) ON DELETE SET NULL;
    `)
  }
  this.db.exec(`
    DROP TRIGGER IF EXISTS trg_dispatches_delete_heartbeat_interval;
    DROP TABLE IF EXISTS dispatch_heartbeat_intervals;
    UPDATE messages SET read = 1 WHERE type = 'heartbeat' AND read = 0;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_dispatch_follow_up_of
      ON dispatch_contexts(follow_up_of) WHERE follow_up_of IS NOT NULL;
  `)
}
