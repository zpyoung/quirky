import type { MobileBrowserViewMode } from './browser-screencast-request'

const BROWSER_VIEW_MODE_STATE_LIMIT = 40
const browserViewModeByPageKey = new Map<string, MobileBrowserViewMode>()
const phoneOpenedPages = new Set<string>()

export function getInitialMobileBrowserViewMode(
  worktreeId: string,
  browserPageId: string | null,
  url = 'about:blank'
): MobileBrowserViewMode {
  const pageKey = makeBrowserViewModePageKey(worktreeId, browserPageId)
  if (!pageKey) {
    return defaultMobileBrowserViewMode(url)
  }
  return (
    browserViewModeByPageKey.get(pageKey) ??
    (phoneOpenedPages.has(pageKey) ? 'mobile' : defaultMobileBrowserViewMode(url))
  )
}

export function markPhoneOpenedBrowserPage(worktreeId: string, browserPageId: string): void {
  const pageKey = makeBrowserViewModePageKey(worktreeId, browserPageId)
  if (pageKey) {
    phoneOpenedPages.delete(pageKey)
    phoneOpenedPages.add(pageKey)
    trimBrowserPageKeys(phoneOpenedPages)
  }
}

export function unmarkPhoneOpenedBrowserPage(worktreeId: string, browserPageId: string): void {
  const pageKey = makeBrowserViewModePageKey(worktreeId, browserPageId)
  if (pageKey) {
    phoneOpenedPages.delete(pageKey)
  }
}

function defaultMobileBrowserViewMode(url: string): MobileBrowserViewMode {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'file:' && /\.html?$/i.test(parsed.pathname) ? 'mobile' : 'web'
  } catch {
    return 'web'
  }
}

export function saveMobileBrowserViewMode(
  worktreeId: string,
  browserPageId: string | null,
  viewMode: MobileBrowserViewMode
): void {
  const pageKey = makeBrowserViewModePageKey(worktreeId, browserPageId)
  if (!pageKey) {
    return
  }
  browserViewModeByPageKey.delete(pageKey)
  browserViewModeByPageKey.set(pageKey, viewMode)
  trimBrowserPageKeys(browserViewModeByPageKey)
}

function trimBrowserPageKeys(keys: Map<string, MobileBrowserViewMode> | Set<string>): void {
  if (keys.size > BROWSER_VIEW_MODE_STATE_LIMIT) {
    const oldestKey = keys.keys().next().value
    if (oldestKey !== undefined) {
      keys.delete(oldestKey)
    }
  }
}

export function clearMobileBrowserViewModeState(): void {
  browserViewModeByPageKey.clear()
  phoneOpenedPages.clear()
}

function makeBrowserViewModePageKey(
  worktreeId: string,
  browserPageId: string | null
): string | null {
  return browserPageId ? `${worktreeId}:${browserPageId}` : null
}
