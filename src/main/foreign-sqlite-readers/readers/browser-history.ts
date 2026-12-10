import { statSync } from 'node:fs'
import SyncDatabase from '../../sqlite/sync-database'
import { redactBrowserMetadata } from '../../../shared/browser-metadata-redaction'
import type { BrowserHistoryEntry } from '../../../shared/browser-workspace-types'
import {
  MAX_BROWSER_HISTORY_ENTRIES,
  normalizeBrowserHistoryUrl
} from '../../../shared/workspace-session-browser-history'
import type { BrowserHistoryFormat, BrowserHistoryReadResult } from '../browser-history-result'

const CHROMIUM_EPOCH_MS = 11_644_473_600_000n
const SAFARI_EPOCH_SECONDS = 978_307_200
const QUERIES = {
  chromium: `SELECT url, substr(title, 1, 512) AS title, visit_count, last_visit_time AS visited
    FROM urls WHERE hidden = 0 AND visit_count > 0 AND length(url) BETWEEN 1 AND 2048
    ORDER BY last_visit_time DESC, id DESC LIMIT ?`,
  firefox: `SELECT url, substr(title, 1, 512) AS title, visit_count, last_visit_date AS visited
    FROM moz_places WHERE hidden = 0 AND visit_count > 0 AND last_visit_date IS NOT NULL
    AND length(url) BETWEEN 1 AND 2048 ORDER BY last_visit_date DESC, id DESC LIMIT ?`,
  safari: `WITH recent AS MATERIALIZED (
    SELECT i.id, i.url, i.visit_count, MAX(v.visit_time) AS visited
    FROM history_items i JOIN history_visits v ON v.history_item = i.id
    WHERE length(i.url) BETWEEN 1 AND 2048 GROUP BY i.id ORDER BY visited DESC, i.id DESC LIMIT ?
  ) SELECT url, visit_count, visited, (
    SELECT substr(v.title, 1, 512) FROM history_visits v WHERE v.history_item = recent.id
    AND v.title != '' ORDER BY v.visit_time DESC, v.id DESC LIMIT 1
  ) AS title FROM recent ORDER BY visited DESC, id DESC`
} satisfies Record<BrowserHistoryFormat, string>

function timestamp(value: unknown, format: BrowserHistoryFormat): number {
  if (format === 'safari') {
    return typeof value === 'number' || typeof value === 'bigint'
      ? Math.floor((Number(value) + SAFARI_EPOCH_SECONDS) * 1_000)
      : 0
  }
  return typeof value === 'bigint'
    ? Number(value / 1_000n - (format === 'chromium' ? CHROMIUM_EPOCH_MS : 0n))
    : 0
}

function safeHistoryUrl(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null
  }
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return null
    }
    url.username = ''
    url.password = ''
    return redactBrowserMetadata({ url: url.href }).url
  } catch {
    return null
  }
}

export function readBrowserHistoryDatabase(
  dbPath: string,
  format: BrowserHistoryFormat
): BrowserHistoryReadResult {
  try {
    if (!statSync(dbPath).isFile()) {
      return { status: 'missing' }
    }
    // Read a consistent SQLite snapshot without copying private rows to a temporary file.
    const db = new SyncDatabase(dbPath, { readonly: true, timeout: 500 })
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY')
      const entries: BrowserHistoryEntry[] = []
      const seen = new Set<string>()
      let skippedCount = 0
      const now = Date.now()
      const query = db.prepare(QUERIES[format])
      query.setReadBigInts(true)
      for (const row of query.iterate(MAX_BROWSER_HISTORY_ENTRIES * 2)) {
        const url = safeHistoryUrl(row.url)
        const visited = timestamp(row.visited, format)
        if (!url || !Number.isFinite(visited) || visited <= 0) {
          skippedCount++
          continue
        }
        const normalizedUrl = normalizeBrowserHistoryUrl(url)
        if (seen.has(normalizedUrl)) {
          skippedCount++
          continue
        }
        seen.add(normalizedUrl)
        const title = typeof row.title === 'string' ? row.title.trim() : ''
        entries.push({
          url,
          normalizedUrl,
          title: redactBrowserMetadata({ title }).title,
          lastVisitedAt: Math.min(visited, now),
          visitCount: Math.max(1, Math.min(100_000, Number(row.visit_count) || 1))
        })
        if (entries.length === MAX_BROWSER_HISTORY_ENTRIES) {
          break
        }
      }
      return { status: 'ok', entries, skippedCount }
    } finally {
      db.close()
    }
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    const errcode = error instanceof Error && 'errcode' in error ? error.errcode : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { status: 'missing' }
    }
    if (code === 'EACCES' || code === 'EPERM' || errcode === 3) {
      return { status: 'permission-denied' }
    }
    if (typeof errcode === 'number' && ((errcode & 255) === 5 || (errcode & 255) === 6)) {
      return { status: 'locked' }
    }
    return { status: 'error' }
  }
}
