import type { TerminalTab } from '../../../../shared/terminal-tab-types'
import { parsePaneKey } from '../../../../shared/stable-pane-id'
import { isStructuredTab } from '../../../../shared/structured-agent-session-tab'
import type { Tab } from '../../../../shared/tab-types'

export type PromptCacheCountdownSelection = {
  startedAt: number
  ttlMs: number
}

function getCacheTimerTabId(key: string): string | null {
  const separator = key.indexOf(':')
  return separator > 0 ? key.slice(0, separator) : null
}

/** The oldest running cache start among the worktree's terminal panes and native chat panes. */
export function getMostUrgentPromptCacheStartedAt(
  tabs: readonly Pick<TerminalTab, 'id'>[] | undefined,
  cacheTimerByKey: Record<string, number | null>,
  unifiedTabs: readonly Pick<Tab, 'id' | 'contentType' | 'agentSessionAgent'>[] = []
): number | null {
  const tabIds = new Set(tabs?.map((tab) => tab.id))
  for (const tab of unifiedTabs) {
    if (isStructuredTab(tab)) {
      tabIds.add(tab.id)
    }
  }
  if (tabIds.size === 0) {
    return null
  }
  let oldest: number | null = null
  for (const [key, startedAt] of Object.entries(cacheTimerByKey)) {
    if (startedAt == null) {
      continue
    }
    const tabId = getCacheTimerTabId(key)
    if (!tabId || !tabIds.has(tabId)) {
      continue
    }
    if (oldest === null || startedAt < oldest) {
      oldest = startedAt
    }
  }
  return oldest
}

export function getPromptCacheCountdownForPane(
  paneKey: string,
  cacheTimerByKey: Record<string, number | null>,
  ttlMs: number
): PromptCacheCountdownSelection | null {
  if (ttlMs <= 0 || parsePaneKey(paneKey) === null) {
    return null
  }
  const startedAt = cacheTimerByKey[paneKey]
  return startedAt == null ? null : { startedAt, ttlMs }
}
