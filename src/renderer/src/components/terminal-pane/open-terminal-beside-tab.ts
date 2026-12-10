import { useAppStore } from '@/store'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/constants'
import { revealFloatingWorkspacePanel } from '@/lib/floating-workspace-panel-reveal'
import { activateAndRevealWorkspace } from '@/lib/worktree-activation'

/** Opens a new terminal where this tab lives; a new terminal's shell has Quirky's agent functions. */
export function openTerminalBesideTab(terminalTabId: string): boolean {
  const state = useAppStore.getState()
  const tab = Object.values(state.unifiedTabsByWorktree)
    .flat()
    .find(
      (candidate) => candidate.contentType === 'terminal' && candidate.entityId === terminalTabId
    )
  if (!tab) {
    return false
  }
  if (tab.worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    if (!revealFloatingWorkspacePanel(state)) {
      return false
    }
    void state.openNewTerminalTabInActiveWorkspace({
      worktreeId: tab.worktreeId,
      groupId: tab.groupId
    })
    return true
  }
  // Why always: Activity can show this pane behind its own view even when its workspace is active.
  if (activateAndRevealWorkspace(tab.worktreeId) === false) {
    return false
  }
  void useAppStore.getState().openNewTerminalTabInActiveWorkspace({
    worktreeId: tab.worktreeId,
    groupId: tab.groupId
  })
  return true
}
