import type { AgentJournalVisualItem } from '../agent-session-journal-v1-items'

/** Stored specs start with their title, so it is readable even where the rest was cut off. */
const LEADING_TITLE = /^\{"title":("(?:[^"\\]|\\.)+")/u

/** The title a view goes by: the one it was opened with, else its spec's own. */
export function visualItemTitle({
  title,
  spec
}: Pick<AgentJournalVisualItem, 'title' | 'spec'>): string | undefined {
  if (title) {
    return title
  }
  const stored = LEADING_TITLE.exec(spec.head)?.[1]
  if (stored === undefined) {
    return undefined
  }
  try {
    return String(JSON.parse(stored))
  } catch {
    return undefined
  }
}
