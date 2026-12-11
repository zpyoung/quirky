import type { OrchestrationDb } from '../orchestration/db'

export type TerminalMentionHandleStore = {
  reservations: ReadonlyMap<string, string>
  save(ownerKey: string, handle: string): void
}

const stores = new WeakMap<OrchestrationDb, TerminalMentionHandleStore>()

export function terminalMentionHandleStore(db: OrchestrationDb): TerminalMentionHandleStore {
  const existing = stores.get(db)
  if (existing) {
    return existing
  }
  const reservations = new Map<string, string>()
  for (const { pane_key, handle } of db.db
    .prepare('SELECT pane_key, handle FROM terminal_mention_handles')
    .iterate()) {
    if (typeof pane_key === 'string' && typeof handle === 'string') {
      reservations.set(pane_key, handle)
    }
  }
  const save = db.db.prepare(
    `INSERT INTO terminal_mention_handles (pane_key, handle) VALUES (?, ?)
     ON CONFLICT(pane_key) DO UPDATE SET handle = excluded.handle`
  )
  const store: TerminalMentionHandleStore = {
    reservations,
    save: (ownerKey, handle) => {
      save.run(ownerKey, handle)
      reservations.set(ownerKey, handle)
    }
  }
  stores.set(db, store)
  return store
}
