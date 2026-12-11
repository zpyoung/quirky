import { remoteRpcContentBudget } from '../../../../shared/remote-rpc-content-budget'
import {
  GitFolderScmMutateParams,
  GitGraphCommitActionParams,
  GitScmMutateParams,
  GitScmParams,
  GitSwitchLocalBranchParams
} from '../../../../shared/rpc-contract/git-scm-params'
import { defineMethod } from '../core'

export const GIT_SCM_METHODS = [
  defineMethod({
    name: 'git.scm',
    permission: 'workspace',
    params: GitScmParams,
    handler: (params, { runtime, requestId, clientKind, signal }) =>
      runtime.runRuntimeScm(
        params.target,
        params.command,
        signal,
        clientKind && requestId ? remoteRpcContentBudget(requestId) : undefined
      )
  }),
  defineMethod({
    name: 'git.scmMutate',
    permission: 'workspace',
    params: GitScmMutateParams,
    handler: (params, { runtime, clientKind, signal }) => {
      if (clientKind === 'mobile') {
        throw new Error('This Source Control action is available only on desktop.')
      }
      return runtime.runRuntimeScm(params.target, params.command, signal)
    }
  }),
  defineMethod({
    name: 'git.folderScmMutate',
    permission: 'workspace',
    params: GitFolderScmMutateParams,
    handler: ({ target, command }, { runtime, signal }) =>
      runtime.runRuntimeFolderScmMutation(target, command, signal)
  }),
  defineMethod({
    name: 'git.graphCommitAction',
    permission: 'workspace',
    params: GitGraphCommitActionParams,
    handler: ({ target, command }, { runtime, signal }) =>
      runtime.runRuntimeScm(target, command, signal)
  }),
  defineMethod({
    name: 'git.switchLocalBranch',
    permission: 'workspace',
    params: GitSwitchLocalBranchParams,
    handler: ({ worktree, branch, expectedHead }, { runtime, signal }) =>
      runtime.runRuntimeScm(
        { worktree },
        { kind: 'switch', branch, mode: 'local', expectedHead },
        signal
      )
  })
]
