import type { AppState } from '@/store/types'
import { CLIENT_PLATFORM } from '@/lib/new-workspace'
import { getExecutionHostIdForWorktree } from '@/lib/worktree-runtime-owner'
import { parseExecutionHostId } from '../../../shared/execution-host'

// Which platform's grammar an Agent Session History resume is written in: the target
// workspace's host, or Linux when the agent runs over SSH or a paired runtime.

export function getAiVaultResumePlatform(
  state: Pick<
    AppState,
    | 'activeRepoId'
    | 'activeWorktreeId'
    | 'folderWorkspaces'
    | 'projectGroups'
    | 'projects'
    | 'repos'
    | 'settings'
    | 'worktreesByRepo'
  >,
  worktreeId?: string | null
): NodeJS.Platform {
  const targetWorktreeId = worktreeId ?? state.activeWorktreeId
  const executionHost = parseExecutionHostId(getExecutionHostIdForWorktree(state, targetWorktreeId))
  return executionHost?.kind === 'ssh' || executionHost?.kind === 'runtime'
    ? 'linux'
    : CLIENT_PLATFORM
}
