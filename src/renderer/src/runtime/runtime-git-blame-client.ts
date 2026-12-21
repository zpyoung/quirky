import type { GitBlameResult } from '../../../shared/git-blame-types'
import { GIT_BLAME_CAPABILITY } from '../../../shared/source-control-runtime-capabilities'
import { callRuntimeGit, type RuntimeGitContext } from './runtime-git-client-context'
import { runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { callScm } from './runtime-scm-client'

const UNAVAILABLE: GitBlameResult = { kind: 'unavailable' }

export async function getRuntimeGitBlame(
  context: RuntimeGitContext,
  filePath: string,
  knownHeadOid?: string,
  folderWorkspaceId?: string
): Promise<GitBlameResult> {
  const { target } = context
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
    if (
      target.kind === 'environment' &&
      (!context.worktreeId ||
        !(await runtimeEnvironmentSupportsCapability(target.environmentId, GIT_BLAME_CAPABILITY)))
    ) {
      return UNAVAILABLE
    }
    return await callRuntimeGit<GitBlameResult>(
      context,
      'git.blame',
      { filePath, knownHeadOid },
      { timeoutMs: 120_000 }
    )
  } catch {
    return UNAVAILABLE
  }
}
