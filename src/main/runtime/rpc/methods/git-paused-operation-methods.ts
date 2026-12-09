import {
  GitUpdatePausedOperation,
  WorktreeSelector
} from '../../../../shared/rpc-contract/git-params'
import { defineMethod } from '../core'

export const GIT_PAUSED_OPERATION_METHODS = [
  defineMethod({
    name: 'git.pausedOperation',
    permission: 'workspace',
    params: WorktreeSelector,
    handler: async ({ worktree }, { runtime }) => runtime.readRuntimeGitPausedOperation(worktree)
  }),
  defineMethod({
    name: 'git.updatePausedOperation',
    permission: 'workspace',
    params: GitUpdatePausedOperation,
    handler: async ({ worktree, ...request }, { runtime, signal }) =>
      runtime.updateRuntimeGitPausedOperation(worktree, request, signal)
  })
]
