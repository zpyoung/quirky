import { isRuntimeCompatBlockError } from '@/runtime/runtime-protocol-compat'
import { callRuntimeRpc, runtimeEnvironmentSupportsCapability } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-launch-runtime-capability'
import { HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY } from '../../../../../../shared/protocol-version'
import type { CreateWorktreeResult } from '../../../../../../shared/worktree/create-types'
import {
  dropHostOwnedCreateSettings,
  type ClientWorktreeCreateSettings
} from './client-worktree-create-settings'
import {
  buildRuntimeWorktreeCreateParams,
  type CreatedWorktreeResult,
  type HostAgentLaunch,
  type WorktreeCreateAttempt,
  type WorktreeCreateRequest
} from './worktree-create-payload'

/**
 * `worktree.create` on a paired host, the one place that decides who plans the agent launch: the
 * host from its own settings, or the desktop's prebuilt command, which every host accepts.
 */
export async function createWorktreeOnRuntimeHost(
  environmentId: string,
  request: WorktreeCreateRequest,
  attempt: WorktreeCreateAttempt,
  clientCreateSettings: ClientWorktreeCreateSettings
): Promise<CreatedWorktreeResult> {
  const call = async (launch?: HostAgentLaunch): Promise<CreateWorktreeResult> =>
    callRuntimeRpc<CreateWorktreeResult>(
      { kind: 'environment', environmentId },
      'worktree.create',
      {
        ...buildRuntimeWorktreeCreateParams(request, attempt, launch),
        // Why: Retry reuses the creation id, so a host that lost only its reply returns that checkout.
        ...(request.creationId ? { clientMutationId: request.creationId } : {}),
        // Why: the host's own store defaults would otherwise override the user's choices,
        // except for settings the host owns, which Settings edits on that host.
        ...((await runtimeEnvironmentSupportsCapability(
          environmentId,
          HOST_OWNED_SETTINGS_RUNTIME_CAPABILITY
        ))
          ? dropHostOwnedCreateSettings(clientCreateSettings)
          : clientCreateSettings)
      },
      { timeoutMs: 10 * 60_000 }
    )
  const launch = request.options?.hostAgentLaunch
  if (!launch || !(await hostPlansAgentLaunch(environmentId))) {
    return call()
  }
  try {
    return { ...(await call(launch)), hostPlannedStartup: true }
  } catch (error) {
    if (!isUnknownAgentRefusal(error)) {
      throw error
    }
    // Why: a host older than the agent refuses its name while validating, before creating anything.
    return call()
  }
}

/** A failed read-only probe keeps the desktop plan; a compat block still stops the create. */
async function hostPlansAgentLaunch(environmentId: string): Promise<boolean> {
  try {
    return await runtimeEnvironmentSupportsCapability(
      environmentId,
      AGENT_LAUNCH_RUNTIME_CAPABILITY
    )
  } catch (error) {
    if (isRuntimeCompatBlockError(error)) {
      throw error
    }
    return false
  }
}

function isUnknownAgentRefusal(error: unknown): boolean {
  return (
    error instanceof RuntimeRpcCallError &&
    error.code === 'invalid_argument' &&
    error.message === 'Unknown TUI agent'
  )
}
