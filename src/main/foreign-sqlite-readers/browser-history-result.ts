import type { BrowserHistoryEntry } from '../../shared/browser-workspace-types'
import { MAX_BROWSER_HISTORY_ENTRIES } from '../../shared/workspace-session-browser-history'

export type BrowserHistoryFormat = 'chromium' | 'firefox' | 'safari'
export type BrowserHistoryReadResult =
  | { status: 'ok'; entries: BrowserHistoryEntry[]; skippedCount: number }
  | { status: 'missing' | 'locked' | 'permission-denied' | 'error' }

export function parseBrowserHistoryReadResult(value: unknown): BrowserHistoryReadResult | null {
  if (typeof value !== 'object' || value === null || !('status' in value)) {
    return null
  }
  switch (value.status) {
    case 'missing':
    case 'locked':
    case 'permission-denied':
    case 'error':
      return { status: value.status }
    case 'ok': {
      if (
        !('entries' in value) ||
        !Array.isArray(value.entries) ||
        value.entries.length > MAX_BROWSER_HISTORY_ENTRIES ||
        !('skippedCount' in value) ||
        typeof value.skippedCount !== 'number' ||
        !Number.isSafeInteger(value.skippedCount) ||
        value.skippedCount < 0
      ) {
        return null
      }
      const entries: BrowserHistoryEntry[] = []
      for (const row of value.entries as unknown[]) {
        if (
          typeof row !== 'object' ||
          row === null ||
          !('url' in row) ||
          typeof row.url !== 'string' ||
          !('normalizedUrl' in row) ||
          typeof row.normalizedUrl !== 'string' ||
          !('title' in row) ||
          typeof row.title !== 'string' ||
          !('lastVisitedAt' in row) ||
          typeof row.lastVisitedAt !== 'number' ||
          !Number.isFinite(row.lastVisitedAt) ||
          !('visitCount' in row) ||
          typeof row.visitCount !== 'number' ||
          !Number.isFinite(row.visitCount)
        ) {
          return null
        }
        entries.push({
          url: row.url,
          normalizedUrl: row.normalizedUrl,
          title: row.title,
          lastVisitedAt: row.lastVisitedAt,
          visitCount: row.visitCount
        })
      }
      return { status: 'ok', entries, skippedCount: value.skippedCount }
    }
    default:
      return null
  }
}
