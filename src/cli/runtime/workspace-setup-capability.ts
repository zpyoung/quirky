import { ORCHESTRATION_WORKER_SETUP_APPROVAL_RUNTIME_CAPABILITY } from '../../shared/orchestration-runtime-capabilities'
import { WORKTREE_CLI_SETUP_APPROVAL_RUNTIME_CAPABILITY } from '../../shared/worktree-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/runtime-types'
import { RuntimeClientError, RuntimeRpcFailureError, type RuntimeRpcResponse } from './types'

export function requiredWorkspaceSetupCapability(method: string, params: unknown) {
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
  capability: string
): void {
  if (!status.ok) {
    throw new RuntimeRpcFailureError(status)
  }
  if (!status.result.capabilities?.includes(capability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky host cannot enforce shared setup approval for workspace creation. Update Quirky on the execution host; no workspace was created.',
      { effectsApplied: false, requestSent: false }
    )
  }
}
