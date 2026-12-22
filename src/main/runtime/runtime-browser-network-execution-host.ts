import type { BrowserNetworkExecutionHost } from '../../shared/browser-network-execution-host'
import { parseExecutionHostId, type ExecutionHostId } from '../../shared/execution-host'
import type { SshConnectionState } from '../../shared/ssh-types'

type RuntimeBrowserNetworkExecutionHostInput = {
  runtimeId: string
  runtimeRevision: number
  executionHostId: ExecutionHostId
  sshState?: SshConnectionState
}

export function resolveRuntimeBrowserNetworkExecutionHost(
  input: RuntimeBrowserNetworkExecutionHostInput
): BrowserNetworkExecutionHost {
  const host = parseExecutionHostId(input.executionHostId)
  if (host?.kind === 'local') {
    return {
      kind: 'native',
      runtimeId: input.runtimeId,
      revision: input.runtimeRevision
    }
  }
  if (host?.kind === 'ssh') {
    const state = input.sshState
    const connectionGeneration = state?.connectionGeneration
    if (
      state?.targetId !== host.targetId ||
      state.status !== 'connected' ||
      !state.providerEpoch ||
      typeof connectionGeneration !== 'number' ||
      !Number.isSafeInteger(connectionGeneration) ||
      connectionGeneration < 0
    ) {
      throw new Error('browser_tunnel_execution_host_unavailable')
    }
    return {
      kind: 'ssh',
      targetId: host.targetId,
      providerEpoch: state.providerEpoch,
      connectionGeneration
    }
  }
  throw new Error('browser_tunnel_execution_host_unavailable')
}
