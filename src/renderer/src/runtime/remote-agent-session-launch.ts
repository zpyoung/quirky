import { AGENT_SESSION_HOST_AUTHORITY_CAPABILITY } from '../../../shared/agent-session-host-authority'
import type { RuntimeCapability } from '../../../shared/protocol-version'
import { RuntimeRpcCallError } from './runtime-rpc-result'
import { runtimeEnvironmentSupportsCapability } from './runtime-rpc-client'
import { isRuntimeCompatBlockError } from './runtime-protocol-compat'

export async function runRemoteAgentSessionLaunch<TResult>(args: {
  environmentId: string
  hostAuthority?: () => Promise<TResult>
  hostAuthorityCapability?: RuntimeCapability
  requireHostAuthority?: true
  legacy: (options: { skipCompatibilityCheck: boolean }) => Promise<TResult>
}): Promise<TResult> {
  const legacy = (options: { skipCompatibilityCheck: boolean }) => {
    if (args.requireHostAuthority) {
      throw new Error(
        'This host cannot honor the selected launch options. Update Quirky on the host or clear the options.'
      )
    }
    return args.legacy(options)
  }
  if (!args.hostAuthority) {
    return await legacy({ skipCompatibilityCheck: false })
  }
  let supported: boolean
  try {
    supported = await runtimeEnvironmentSupportsCapability(
      args.environmentId,
      args.hostAuthorityCapability ?? AGENT_SESSION_HOST_AUTHORITY_CAPABILITY
    )
  } catch (error) {
    if (isRuntimeCompatBlockError(error)) {
      throw error
    }
    // Why: a failed read-only probe has not launched anything, so preserving
    // the legacy path cannot duplicate an agent and keeps transient upgrades neutral.
    return await legacy({ skipCompatibilityCheck: true })
  }
  // Why: choose before invoking either path; an ambiguous structured outcome
  // must never trigger a legacy retry that could spawn a duplicate.
  if (!supported) {
    return await legacy({ skipCompatibilityCheck: true })
  }
  try {
    return await args.hostAuthority()
  } catch (error) {
    if (
      error instanceof RuntimeRpcCallError &&
      (error.code === 'agent_session_legacy_required' || error.code === 'method_not_found')
    ) {
      // Why: both responses prove no structured side effect began: the new host rejected an old
      // lower owner before dispatch, or an old host never recognized the method.
      return await legacy({ skipCompatibilityCheck: true })
    }
    throw error
  }
}
