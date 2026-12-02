import { useMemo } from 'react'
import { useAppStore } from '@/store'
import {
  deriveNotesSendAgentTargets,
  type NotesSendAgentTarget
} from '@/lib/notes-send-agent-targets'
import { projectWorktreeIds } from './issue-location-worktree'

export type IssueProjectSession = {
  worktreeId: string
  worktreeName: string
  target: NotesSendAgentTarget
}

/** Running chats and terminal agents across a project's workspaces, for "Send to open session". */
export function useIssueProjectSessions(projectKey: string | null): IssueProjectSession[] {
  const repos = useAppStore((state) => state.repos)
  const worktreesByRepo = useAppStore((state) => state.worktreesByRepo)
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  const getKnownWorktreeById = useAppStore((state) => state.getKnownWorktreeById)
  const agentStatusByPaneKey = useAppStore((state) => state.agentStatusByPaneKey)
  const tabsByWorktree = useAppStore((state) => state.tabsByWorktree)
  const unifiedTabsByWorktree = useAppStore((state) => state.unifiedTabsByWorktree)
  const terminalLayoutsByTabId = useAppStore((state) => state.terminalLayoutsByTabId)
  const ptyIdsByTabId = useAppStore((state) => state.ptyIdsByTabId)
  const runtimePaneTitlesByTabId = useAppStore((state) => state.runtimePaneTitlesByTabId)

  return useMemo(() => {
    if (!projectKey) {
      return []
    }
    const ids = projectWorktreeIds(
      { repos, worktreesByRepo, activeWorktreeId, getKnownWorktreeById },
      projectKey
    )
    const tabState = {
      agentStatusByPaneKey,
      tabsByWorktree,
      unifiedTabsByWorktree,
      terminalLayoutsByTabId,
      ptyIdsByTabId,
      runtimePaneTitlesByTabId
    }
    return ids.flatMap((worktreeId) => {
      const worktreeName = getKnownWorktreeById(worktreeId)?.displayName ?? worktreeId
      return deriveNotesSendAgentTargets(tabState, worktreeId).map((target) => ({
        worktreeId,
        worktreeName,
        target
      }))
    })
  }, [
    projectKey,
    repos,
    worktreesByRepo,
    activeWorktreeId,
    getKnownWorktreeById,
    agentStatusByPaneKey,
    tabsByWorktree,
    unifiedTabsByWorktree,
    terminalLayoutsByTabId,
    ptyIdsByTabId,
    runtimePaneTitlesByTabId
  ])
}
