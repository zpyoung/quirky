import { pairedClientContentBudget } from '../remote-content-budget'
import { defineMethod } from '../core'
import { remoteRpcResultExceedsContentBudget } from '../../../../shared/remote-rpc-content-budget'
import {
  GitBlame,
  GitBranchDiff,
  GitCommitDiff,
  GitDiff
} from '../../../../shared/rpc-contract/git-params'

export const GIT_DIFF_METHODS = [
  defineMethod({
    name: 'git.blame',
    permission: 'workspace',
    params: GitBlame,
    handler: async (params, { runtime, clientKind, caller, requestId }) => {
      const result = await runtime.getRuntimeGitBlame(
        params.worktree,
        params.filePath,
        params.knownHeadOid
      )
      const budget = pairedClientContentBudget({ caller, clientKind, requestId })
      return result.kind === 'ready' &&
        budget !== undefined &&
        remoteRpcResultExceedsContentBudget(result, budget, ['headText'])
        ? { kind: 'too-large' as const }
        : result
    }
  }),
  defineMethod({
    name: 'git.diff',
    permission: 'workspace',
    params: GitDiff,
    handler: async (params, { runtime, clientKind, caller, requestId, signal }) =>
      runtime.getRuntimeGitDiff(
        params.worktree,
        params.filePath,
        params.staged,
        params.compareAgainstHead,
        pairedClientContentBudget({ caller, clientKind, requestId }),
        signal,
        params.oldPath,
        ...(params.legacyTextPreview ? ([true] as const) : [])
      )
  }),
  defineMethod({
    name: 'git.branchDiff',
    permission: 'workspace',
    params: GitBranchDiff,
    handler: async (params, { runtime, clientKind, caller, requestId }) =>
      runtime.getRuntimeGitBranchDiff(
        params.worktree,
        params.compare,
        params.filePath,
        params.oldPath,
        pairedClientContentBudget({ caller, clientKind, requestId })
      )
  }),
  defineMethod({
    name: 'git.commitDiff',
    permission: 'workspace',
    params: GitCommitDiff,
    handler: async (params, { runtime, clientKind, caller, requestId }) =>
      runtime.getRuntimeGitCommitDiff(
        params.worktree,
        {
          commitOid: params.commitOid,
          parentOid: params.parentOid,
          filePath: params.filePath,
          oldPath: params.oldPath
        },
        pairedClientContentBudget({ caller, clientKind, requestId })
      )
  })
]
