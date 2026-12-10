import type { BrowserHistoryEntry } from './browser-workspace-types'
import type { WorkspaceSessionState } from './workspace-session-state-types'
import { redactKagiSessionToken } from './browser-url'

export const MAX_BROWSER_HISTORY_ENTRIES = 1_000

function normalizeRedactedBrowserHistoryUrl(url: string): string {
  try {
    const parsed = new URL(url)
    parsed.hostname = parsed.hostname.toLowerCase()
    parsed.protocol = parsed.protocol.toLowerCase()
    let normalized = parsed.toString()
    if (normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1)
    }
    return normalized
  } catch {
    return url.toLowerCase()
  }
}

export function normalizeBrowserHistoryUrl(url: string): string {
  return normalizeRedactedBrowserHistoryUrl(redactKagiSessionToken(url))
}

export function normalizeBrowserHistoryEntries(
  entries: readonly BrowserHistoryEntry[]
): BrowserHistoryEntry[] {
  const seen = new Set<string>()
  const normalizedEntries: BrowserHistoryEntry[] = []
  // Persisted history may be unordered; normalize only until the retained cap is filled.
  const candidates = [...entries].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt)

  for (const entry of candidates) {
    const url = entry.url
    const safeUrl = redactKagiSessionToken(url)
    const key = normalizeRedactedBrowserHistoryUrl(safeUrl)
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const rawTitle = entry.title
    const rawFaviconUrl = entry.faviconUrl
    const title = redactKagiSessionToken(rawTitle)
    const faviconUrl = rawFaviconUrl ? redactKagiSessionToken(rawFaviconUrl) : rawFaviconUrl
    normalizedEntries.push(
      url === safeUrl &&
        entry.normalizedUrl === key &&
        title === rawTitle &&
        faviconUrl === rawFaviconUrl
        ? entry
        : {
            ...entry,
            url: safeUrl,
            normalizedUrl: key,
            title,
            ...(faviconUrl === rawFaviconUrl ? {} : { faviconUrl })
          }
    )
    if (normalizedEntries.length >= MAX_BROWSER_HISTORY_ENTRIES) {
      break
    }
  }
  return normalizedEntries
}

export function pruneWorkspaceSessionBrowserHistory(
  session: WorkspaceSessionState
): WorkspaceSessionState {
  if (!session.browserUrlHistory) {
    return session
  }
  const browserUrlHistory = normalizeBrowserHistoryEntries(session.browserUrlHistory)
  if (
    browserUrlHistory.length === session.browserUrlHistory.length &&
    browserUrlHistory.every((entry, index) => entry === session.browserUrlHistory?.[index])
  ) {
    return session
  }
  return { ...session, browserUrlHistory }
}
