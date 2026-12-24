import { activateAndRevealWorkspace } from '@/lib/worktree-activation'
import { activateTabAndFocusPane } from '@/lib/activate-tab-and-focus-pane'
import { activateTerminalTabOnOwner } from '@/lib/terminal-tab-owner-activation'
import { activateStructuredAgentSessionTab } from '@/lib/structured-agent-session-tab-activation'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/runtime-client-target'
import type { DashboardRevealAgentArgs } from '../../../../shared/dashboard-snapshot'

/** Click-to-focus from either Agent Dashboard surface (pop-out relay or in-window drawer). */
export function revealDashboardAgent(args: DashboardRevealAgentArgs): boolean {
  const activated = activateAndRevealWorkspace(
    args.worktreeId,
    args.executionHostId ? { executionHostId: args.executionHostId } : undefined
  )
  if (activated === false) {
    return false
  }
  if (
    activateStructuredAgentSessionTab({
      worktreeId: args.worktreeId,
      tabId: args.tabId,
      target: ipcOrRuntimeTargetForHostId(args.executionHostId) ?? undefined
    })
  ) {
    return true
  }
  activateTabAndFocusPane(args.tabId, args.leafId, { flashFocusedPane: true })
  activateTerminalTabOnOwner(args.worktreeId, args.tabId, args.leafId)
  return true
}
