import {
  hydrateWorkspaceActivityWindow,
  isValidWorkspaceActivityCustomDays,
  isWorkspaceActivityWindow,
  type WorkspaceActivityWindow
} from './workspace-activity-window'

export type WorkspaceActivityUIInput = {
  workspaceActivityWindow?: unknown
  workspaceActivityCustomDays?: unknown
  hideSleepingWorkspaces?: unknown
  showSleepingWorkspaces?: unknown
  showInactiveWorkspaces?: unknown
}

export type NormalizedWorkspaceActivityUI = {
  workspaceActivityWindow: WorkspaceActivityWindow
  workspaceActivityCustomDays: number
  hideSleepingWorkspaces: boolean
}

export function normalizeWorkspaceActivityUI(
  input: WorkspaceActivityUIInput | null | undefined
): NormalizedWorkspaceActivityUI {
  const hydrated = hydrateWorkspaceActivityWindow(input ?? {})
  return {
    workspaceActivityWindow: hydrated.workspaceActivityWindow,
    workspaceActivityCustomDays: hydrated.workspaceActivityCustomDays,
    hideSleepingWorkspaces: hydrated.showSleepingWorkspaces === false
  }
}

function legacyHideSleeping(updates: WorkspaceActivityUIInput): boolean | undefined {
  if (typeof updates.hideSleepingWorkspaces === 'boolean') {
    return updates.hideSleepingWorkspaces
  }
  if (typeof updates.showSleepingWorkspaces === 'boolean') {
    return !updates.showSleepingWorkspaces
  }
  if (typeof updates.showInactiveWorkspaces === 'boolean') {
    return !updates.showInactiveWorkspaces
  }
  return undefined
}

export function mergeWorkspaceActivityUI(
  current: WorkspaceActivityUIInput | null | undefined,
  updates: WorkspaceActivityUIInput
): NormalizedWorkspaceActivityUI {
  const result = normalizeWorkspaceActivityUI(current)
  if (isWorkspaceActivityWindow(updates.workspaceActivityWindow)) {
    result.workspaceActivityWindow = updates.workspaceActivityWindow
  } else {
    const hide = legacyHideSleeping(updates)
    if (hide === true) {
      result.workspaceActivityWindow = 'live-only'
    } else if (hide === false && result.workspaceActivityWindow === 'live-only') {
      // time windows already show sleeping workspaces; a legacy toggle must not erase them.
      result.workspaceActivityWindow = 'all'
    }
  }
  if (isValidWorkspaceActivityCustomDays(updates.workspaceActivityCustomDays)) {
    result.workspaceActivityCustomDays = updates.workspaceActivityCustomDays
  }
  result.hideSleepingWorkspaces = result.workspaceActivityWindow === 'live-only'
  return result
}
