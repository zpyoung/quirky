import type { WorkspaceSessionState } from '../../../shared/workspace-session-state-types'
import type { RetiredTerminalSurface } from '../../runtime/mobile-session-terminal-retirement'

export function replacedPaneBindingState(
  session: WorkspaceSessionState,
  binding: { worktreeId: string; tabId: string; leafId: string; ptyId: string }
): 'current' | 'unbound' | 'taken' {
  const savedPtyId =
    session.terminalLayoutsByTabId?.[binding.tabId]?.ptyIdsByLeafId?.[binding.leafId]
  if (!savedPtyId) {
    return 'unbound'
  }
  if (
    savedPtyId !== binding.ptyId ||
    !session.tabsByWorktree?.[binding.worktreeId]?.some((tab) => tab.id === binding.tabId)
  ) {
    return 'taken'
  }
  return 'current'
}

/** The caller fences the old owner; a restart keeps the pane and removes only its process binding. */
export function clearReplacedPaneBinding(
  session: WorkspaceSessionState,
  surface: RetiredTerminalSurface
): WorkspaceSessionState {
  const layout = session.terminalLayoutsByTabId[surface.parentTabId]
  if (!layout || layout.ptyIdsByLeafId?.[surface.leafId] !== surface.ptyId) {
    return session
  }
  const ptyIdsByLeafId = { ...layout.ptyIdsByLeafId }
  delete ptyIdsByLeafId[surface.leafId]
  const terminalPtyIncarnationsByPaneKey = { ...session.terminalPtyIncarnationsByPaneKey }
  delete terminalPtyIncarnationsByPaneKey[`${surface.parentTabId}:${surface.leafId}`]
  return {
    ...session,
    terminalPtyIncarnationsByPaneKey,
    terminalLayoutsByTabId: {
      ...session.terminalLayoutsByTabId,
      [surface.parentTabId]: { ...layout, ptyIdsByLeafId }
    },
    tabsByWorktree: {
      ...session.tabsByWorktree,
      [surface.worktreeId]: (session.tabsByWorktree[surface.worktreeId] ?? []).map((tab) =>
        tab.id === surface.parentTabId && tab.ptyId === surface.ptyId
          ? { ...tab, ptyId: null }
          : tab
      )
    }
  }
}
