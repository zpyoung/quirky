import { ORCHESTRATION_WORKER_SETUP_APPROVAL_RUNTIME_CAPABILITY } from '../../shared/orchestration-runtime-capabilities'
import {
  WORKTREE_CLI_SETUP_APPROVAL_RUNTIME_CAPABILITY,
  WORKTREE_CREATE_REPLAY_RUNTIME_CAPABILITY
} from '../../shared/worktree-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/runtime-types'
import { RuntimeClientError, RuntimeRpcFailureError, type RuntimeRpcResponse } from './types'

export function requiredWorkspaceSetupCapability(method: string, params: unknown) {
  if (method === 'worktree.createReplay' || method === 'folderWorkspace.createReplay') {
    return WORKTREE_CREATE_REPLAY_RUNTIME_CAPABILITY
  }
  if (
    (method === 'worktree.create' || method === 'folderWorkspace.create') &&
    params &&
    typeof params === 'object' &&
    'operationId' in params &&
    params.operationId !== undefined
  ) {
    return WORKTREE_CREATE_REPLAY_RUNTIME_CAPABILITY
  }
  if (method === 'worktree.create') {
    return WORKTREE_CLI_SETUP_APPROVAL_RUNTIME_CAPABILITY
  }
  if (!params || typeof params !== 'object') {
    return undefined
  }
  if (
    (method === 'agent.launch' || method === 'agent.launchReplay') &&
    'target' in params &&
    params.target &&
    typeof params.target === 'object' &&
    'kind' in params.target &&
    params.target.kind === 'create-worktree'
  ) {
    return WORKTREE_CLI_SETUP_APPROVAL_RUNTIME_CAPABILITY
  }
  if (
    method === 'orchestration.workerStart' &&
    'worktree' in params &&
    (params.worktree === 'new-child' || params.worktree === 'new-top-level')
  ) {
    return ORCHESTRATION_WORKER_SETUP_APPROVAL_RUNTIME_CAPABILITY
  }
  return undefined
}

export function assertWorkspaceSetupCapability(
  status: RuntimeRpcResponse<RuntimeStatus>,
  capability: string,
  method: string
): void {
  if (!status.ok) {
    throw new RuntimeRpcFailureError(status)
  }
  const advertised = status.result.capabilities
  const supports = (required: string) => Array.isArray(advertised) && advertised.includes(required)
  if (capability === WORKTREE_CREATE_REPLAY_RUNTIME_CAPABILITY) {
    if (!supports(capability)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This host cannot verify a create receipt. If a previous request may have reached it, inspect the workspace list on the original host before creating anything again.',
        { requestSent: false }
      )
    }
    if (method !== 'worktree.create') {
      return
    }
    capability = WORKTREE_CLI_SETUP_APPROVAL_RUNTIME_CAPABILITY
  }
  if (!supports(capability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky host cannot enforce shared setup approval for workspace creation. Update Quirky on the execution host; no workspace was created.',
      { effectsApplied: false, requestSent: false }
    )
  }
}
