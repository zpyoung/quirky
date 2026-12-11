import type { OrchestrationDb } from '../orchestration/db'

export type TerminalMentionHandleStore = {
  handlesByPane: ReadonlyMap<string, string>
  save(paneKey: string, handle: string): void
}

const stores = new WeakMap<OrchestrationDb, TerminalMentionHandleStore>()

export function terminalMentionHandleStore(db: OrchestrationDb): TerminalMentionHandleStore {
  const existing = stores.get(db)
  if (existing) {
    return existing
  }
  const handlesByPane = new Map<string, string>()
  for (const { pane_key, handle } of db.db
    .prepare('SELECT pane_key, handle FROM terminal_mention_handles')
    .iterate()) {
    if (typeof pane_key === 'string' && typeof handle === 'string') {
      handlesByPane.set(pane_key, handle)
    }
  }
  const save = db.db.prepare(
    `INSERT INTO terminal_mention_handles (pane_key, handle) VALUES (?, ?)
     ON CONFLICT(pane_key) DO UPDATE SET handle = excluded.handle`
  )
  const store: TerminalMentionHandleStore = {
    handlesByPane,
    save: (paneKey, handle) => {
      save.run(paneKey, handle)
      handlesByPane.set(paneKey, handle)
    }
  }
  stores.set(db, store)
  return store
}
