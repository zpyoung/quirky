import type { GitBlameResult } from '../../../shared/git-blame-types'
import { GIT_BLAME_CAPABILITY } from '../../../shared/source-control-runtime-capabilities'
import { resolveLocalWorktreePath, type RuntimeGitContext } from './runtime-git-client-context'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { toRuntimeWorktreeSelector } from './runtime-worktree-selector'
import { callScm } from './runtime-scm-client'

const UNAVAILABLE: GitBlameResult = { kind: 'unavailable' }

export async function getRuntimeGitBlame(
  context: RuntimeGitContext,
  filePath: string,
  knownHeadOid?: string,
  folderWorkspaceId?: string
): Promise<GitBlameResult> {
  const { target, worktreeId } = context
  try {
    if (folderWorkspaceId) {
      const result = await callScm(
        { owner: target, scope: { folderWorkspaceId } },
        {
          kind: 'blame-file',
          filePath,
          knownHeadOid
        }
      )
      return result.kind === 'blame-file' ? result.blame : UNAVAILABLE
    }
    if (target.kind === 'local') {
      return await window.api.git.blame({
        worktreePath: resolveLocalWorktreePath(context),
        connectionId: context.connectionId,
        filePath,
        knownHeadOid
      })
    }
    if (
      !worktreeId ||
      !(await runtimeEnvironmentSupportsCapability(target.environmentId, GIT_BLAME_CAPABILITY))
    ) {
      return UNAVAILABLE
    }
    return await callRuntimeRpc<GitBlameResult>(
      target,
      'git.blame',
      { worktree: toRuntimeWorktreeSelector(worktreeId), filePath, knownHeadOid },
      { timeoutMs: 120_000 }
    )
  } catch {
    return UNAVAILABLE
  }
}
