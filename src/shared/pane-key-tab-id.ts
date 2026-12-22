import { parsePaneKey } from './stable-pane-id'

/** The tab a pane key belongs to, or null when the key names none. */
export function getPaneKeyTabId(paneKey: string): string | null {
  const parsed = parsePaneKey(paneKey)
  if (parsed) {
    return parsed.tabId
  }

  // Why: older hydrated snapshots can still carry `tabId:numericPaneId`, which still names its tab.
  const separatorIndex = paneKey.indexOf(':')
  if (
    separatorIndex <= 0 ||
    separatorIndex !== paneKey.lastIndexOf(':') ||
    separatorIndex === paneKey.length - 1
  ) {
    return null
  }
  return paneKey.slice(0, separatorIndex)
}
