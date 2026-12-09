import { remoteRpcContentBudget } from '../../../../shared/remote-rpc-content-budget'
import { GitScmParams } from '../../../../shared/rpc-contract/git-scm-params'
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
  })
]
