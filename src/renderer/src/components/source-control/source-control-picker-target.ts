import { useAgentDetectionTargetForWorktree } from '@/hooks/useAgentDetectionTarget'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { useAppStore } from '@/store'
import { getRepoExecutionHostId, parseExecutionHostId } from '../../../../shared/execution-host'

export function useSourceControlPickerTarget(
  worktreeId?: string | null,
  repo?: Parameters<typeof getRepoExecutionHostId>[0] | null,
  connectionId?: string | null
): AgentDetectionTarget | undefined {
  const workspaceTarget = useAgentDetectionTargetForWorktree(worktreeId ?? null)
  if (worktreeId) {
    return workspaceTarget
  }
  const host = repo ? parseExecutionHostId(getRepoExecutionHostId(repo)) : null
  if (host?.kind === 'runtime') {
    return { kind: 'runtime', environmentId: host.environmentId }
  }
  if (host?.kind === 'ssh') {
    return { kind: 'ssh', connectionId: host.targetId }
  }
  if (connectionId) {
    return { kind: 'ssh', connectionId }
  }
  return workspaceTarget
}

export function openSourceControlPickerAgentSettings(): void {
  const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
  openSettingsTarget({ pane: 'agents', repoId: null })
  openSettingsPage()
}
