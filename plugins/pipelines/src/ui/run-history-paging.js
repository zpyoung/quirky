/**
 * Accumulates Run History pages for one project (and, when a workspace asked
 * for its history, one workspace). Start with the overview cursor when
 * available; older hosts need a first `runs` read. A page fetched for a key
 * that is no longer current is dropped, never appended to the new list.
 */
export function runHistoryKey({ projectKey, workspaceId }) {
  return JSON.stringify([projectKey || '', workspaceId || ''])
}

/** Existing runs first, then page runs whose IDs are not already there. */
export function mergeRunPage(existing, pageRuns) {
  const seen = new Set((existing || []).map((run) => run.runId))
  const merged = [...(existing || [])]
  for (const run of pageRuns || []) {
    if (run?.runId && !seen.has(run.runId)) {
      seen.add(run.runId)
      merged.push(run)
    }
  }
  return merged
}

export function createRunHistoryPager() {
  let key = null
  let runs = []
  let cursor = null
  let exhausted = false

  return {
    /**
     * Points the pager at `nextKey`, resetting when the project or workspace
     * changed, then folds the newest overview page in front of older pages
     * already loaded. Returns the accumulated runs.
     */
    sync(nextKey, overviewRuns, overviewCursor) {
      if (key !== nextKey || !overviewRuns.length || !runs.length) {
        key = nextKey
        runs = overviewRuns
        cursor = overviewCursor ?? null
        exhausted = overviewCursor === null
      } else if (overviewRuns !== runs) {
        runs = mergeRunPage(overviewRuns, runs)
      }
      return runs
    },
    /** Appends one fetched page. Answers false when the page is stale. */
    append(pageKey, page) {
      if (key !== pageKey) {
        return false
      }
      runs = mergeRunPage(runs, page?.runs)
      cursor = page?.cursor ?? null
      if (!cursor) {
        exhausted = true
      }
      return true
    },
    current() {
      return { key, runs, cursor, exhausted }
    },
    /** The cursor the next fetch should send, or null for the first page. */
    nextCursor() {
      return cursor
    },
    hasMore() {
      return !exhausted && runs.length > 0
    }
  }
}

/** The panel's one pager; renderHistory re-syncs it on every render. */
export const runHistoryPager = createRunHistoryPager()
