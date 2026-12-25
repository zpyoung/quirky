import type { BotHomeFiles } from './bot-home'
import type { BotMemoryHistoryRow, BotSideStore } from './bot-side-store'

function undoSummary(row: Pick<BotMemoryHistoryRow, 'summary'>): string {
  return `Undid: ${row.summary}`
}

/**
 * Undoes one memory change, only while MEMORY.md is still exactly what that change left, so a
 * newer edit is never lost. A tidy-up's filed and archived lines are taken back out too, and
 * undoing that Undo files them again.
 */
export async function undoMemoryChange(
  store: Pick<BotSideStore, 'listMemoryHistory' | 'saveMemoryHistory' | 'addMemoryHistory'>,
  openFiles: () => Promise<BotHomeFiles>,
  botId: string,
  rowId: string
): Promise<boolean> {
  const history = store.listMemoryHistory(botId)
  const row = history.find((entry) => entry.id === rowId)
  if (row === undefined || row.undone) {
    return false
  }
  // matched by content because Undo rows carry no link to the row they undid
  const refile = history.find(
    (entry) =>
      entry.filed !== undefined &&
      entry.before === row.after &&
      entry.after === row.before &&
      undoSummary(entry) === row.summary
  )?.filed
  const files = await openFiles()
  const change =
    refile === undefined
      ? await files.changeMemory((current) => (current === row.after ? row.before : null))
      : await files.applyTidyUp(row.after, { memory: row.before, topics: refile, archive: [] })
  if (change === null) {
    return false
  }
  for (const [topic, lines] of Object.entries(row.filed ?? {})) {
    await files.unfileLines(topic, lines)
  }
  store.saveMemoryHistory({ ...row, undone: true })
  store.addMemoryHistory({ botId, kind: 'undo', ...change, summary: undoSummary(row) })
  return true
}
