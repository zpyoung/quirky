import type {
  RuntimeMobileSessionSnapshotTab,
  RuntimeMobileSessionTabsSnapshot
} from '../../../shared/runtime-types'
import type { TerminalDockPaneState } from '../../../shared/fork-terminal-dock/terminal-dock-pane-state'

export function terminalDockPaneStatesEqual(
  a: TerminalDockPaneState | undefined,
  b: TerminalDockPaneState | undefined
): boolean {
  if (a === b) {
    return true
  }
  return (
    a !== undefined &&
    b !== undefined &&
    a.docked === b.docked &&
    a.gutterRows === b.gutterRows &&
    (a.userUndocked ?? false) === (b.userUndocked ?? false)
  )
}

/** Merges one terminal tab's renderer-published dock record against the
 *  snapshot main already holds, per pane key, instead of letting a full
 *  renderer republish clobber another client's single-pane RPC patch.
 *  `rendererKnown` is the record from the *previous* accepted renderer
 *  publication for this tab: a key absent from `incoming` that `rendererKnown`
 *  never had either is another client's pane the renderer never saw, so it
 *  survives; a key `rendererKnown` did have is a genuine local prune. A key
 *  whose incoming value still matches `rendererKnown` (the renderer hasn't
 *  touched it since) yields to a diverged `existing` value from elsewhere. */
export function mergeRendererTerminalDockByPaneKey(
  incoming: Record<string, TerminalDockPaneState> | undefined,
  existing: Record<string, TerminalDockPaneState> | undefined,
  rendererKnown: Record<string, TerminalDockPaneState> | undefined
): Record<string, TerminalDockPaneState> | undefined {
  if (incoming === undefined || existing === undefined) {
    return incoming ?? existing
  }
  const merged: Record<string, TerminalDockPaneState> = {}
  for (const key of new Set([...Object.keys(incoming), ...Object.keys(existing)])) {
    const incomingValue = incoming[key]
    const existingValue = existing[key]
    if (incomingValue === undefined) {
      if (rendererKnown?.[key] !== undefined) {
        continue
      }
      if (existingValue) {
        merged[key] = existingValue
      }
      continue
    }
    const rendererStillEchoingKnownValue = terminalDockPaneStatesEqual(
      incomingValue,
      rendererKnown?.[key]
    )
    merged[key] =
      rendererStillEchoingKnownValue &&
      existingValue &&
      !terminalDockPaneStatesEqual(existingValue, incomingValue)
        ? existingValue
        : incomingValue
  }
  return merged
}

/** Applies {@link mergeRendererTerminalDockByPaneKey} across every terminal
 *  tab in a renderer's graph publication before it can overwrite the stored
 *  snapshot wholesale — see that function for the merge rule. */
export function mergeRendererTerminalDockAcrossSnapshot(
  incomingSnapshot: RuntimeMobileSessionTabsSnapshot,
  existing: RuntimeMobileSessionTabsSnapshot | undefined,
  rendererKnownByParentTabId:
    | ReadonlyMap<string, Record<string, TerminalDockPaneState> | undefined>
    | undefined
): RuntimeMobileSessionTabsSnapshot {
  if (!existing) {
    return incomingSnapshot
  }
  const existingByParentTabId = new Map<string, Record<string, TerminalDockPaneState> | undefined>()
  for (const tab of existing.tabs) {
    if (tab.type === 'terminal') {
      existingByParentTabId.set(tab.parentTabId, tab.terminalDockByPaneKey)
    }
  }
  let changed = false
  const tabs = incomingSnapshot.tabs.map((tab) => {
    if (tab.type !== 'terminal') {
      return tab
    }
    const merged = mergeRendererTerminalDockByPaneKey(
      tab.terminalDockByPaneKey,
      existingByParentTabId.get(tab.parentTabId),
      rendererKnownByParentTabId?.get(tab.parentTabId)
    )
    if (merged === tab.terminalDockByPaneKey) {
      return tab
    }
    changed = true
    return { ...tab, terminalDockByPaneKey: merged }
  })
  return changed ? { ...incomingSnapshot, tabs } : incomingSnapshot
}

export function buildRendererDockByPaneKeyBaseline(
  tabs: readonly RuntimeMobileSessionSnapshotTab[]
): ReadonlyMap<string, Record<string, TerminalDockPaneState> | undefined> {
  const baseline = new Map<string, Record<string, TerminalDockPaneState> | undefined>()
  for (const tab of tabs) {
    if (tab.type === 'terminal') {
      baseline.set(tab.parentTabId, tab.terminalDockByPaneKey)
    }
  }
  return baseline
}
