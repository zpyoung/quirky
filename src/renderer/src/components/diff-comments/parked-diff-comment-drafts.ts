export type ParkedDraft = { draft: { lineNumber: number; startLine?: number }; body: string }

const MAX_PARKED = 50
/** Text of open drafts whose diff isn't mounted, because another tab covers it or it scrolled away. */
const parked = new Map<string, ParkedDraft>()

export function parkDiffCommentDraft(key: string, draft: ParkedDraft): void {
  parked.delete(key)
  parked.set(key, draft)
  const [oldest] = parked.keys()
  if (parked.size > MAX_PARKED && oldest !== undefined) {
    parked.delete(oldest)
  }
}

/** Hands a draft back once, so that two views of one diff never both hold it. */
export function takeParkedDiffCommentDraft(key: string): ParkedDraft | null {
  const draft = parked.get(key) ?? null
  parked.delete(key)
  return draft
}
