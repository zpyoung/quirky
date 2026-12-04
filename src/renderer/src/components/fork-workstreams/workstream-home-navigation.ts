import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { useAppStore } from '@/store'
import {
  selectWorkstreamHasDashboard,
  selectWorkstreamHomeHostId
} from '@/fork-workstreams/workstream-selectors'
import { normalizeExecutionHostId } from '../../../../shared/execution-host'
import type { WorkstreamHome } from '../../../../shared/fork-workstreams/workstream-types'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'

/** Brings a workstream's home workspace to the front; false when the home is not open on this client. */
export function focusWorkstreamHome(home: WorkstreamHome): boolean {
  const scope = parseWorkspaceKey(home.workspaceKey)
  if (!scope) {
    return false
  }
  const executionHostId = normalizeExecutionHostId(home.hostId) ?? undefined
  const workspaceId = scope.type === 'folder' ? home.workspaceKey : scope.worktreeId
  return activateAndRevealWorkspace(workspaceId, { executionHostId }) !== false
}

/**
 * Lands on the workstream's front door: its dashboard on the Dashboard tab when its host advertises
 * `workstream-liaison.v1` (whether or not the liaison is switched on), otherwise `fallback` (default:
 * its home workspace on the host that owns it). False when nothing opened.
 */
export function openWorkstreamHome(
  workstream: { id: string; home: WorkstreamHome },
  fallback?: () => boolean
): boolean {
  const state = useAppStore.getState()
  if (selectWorkstreamHasDashboard(state, workstream.id)) {
    state.openWorkstreamDashboard(workstream.id)
    return true
  }
  if (fallback) {
    return fallback()
  }
  return focusWorkstreamHome({
    ...workstream.home,
    hostId: selectWorkstreamHomeHostId(state, workstream)
  })
}
