import type { AutomationRun } from '../../shared/automations-types'
import { parsePaneKey } from '../../shared/stable-pane-id'
import type { Store } from '../persistence'

/** A sleep keeps the run's pane bound to its PTY to resume; a close or a respawned pane does not. */
export function runPaneKeepsRunPty(
  store: Pick<Store, 'getWorkspaceSession'>,
  run: AutomationRun
): boolean {
  const pane = parsePaneKey(run.terminalPaneKey ?? '')
  const layout = pane ? store.getWorkspaceSession().terminalLayoutsByTabId[pane.tabId] : undefined
  return Boolean(
    pane && run.terminalPtyId && layout?.ptyIdsByLeafId?.[pane.leafId] === run.terminalPtyId
  )
}
