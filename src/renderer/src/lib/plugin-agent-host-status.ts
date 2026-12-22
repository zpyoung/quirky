import { parseExecutionHostId } from '../../../shared/execution-host'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'
import { readHostStructuredAgentAvailability } from '@/runtime/host-structured-agent-availability'
import { readHostStructuredAgentsForRuntime } from '@/runtime/host-structured-agents'
import { getRuntimeEnvironmentRevision } from '@/runtime/runtime-environment-revision'
import type { AppState } from '@/store/types'
import { pluginAgentStatus, type PluginAgentStatus } from './plugin-agent-status'

/** What this window already knows about why a plugin's agent can't run on a host. */
export function readPluginAgentStatus(
  state: Pick<AppState, 'runtimeStatusByEnvironmentId'>,
  executionHostId: string,
  agent: string
): PluginAgentStatus | null {
  const host = parseExecutionHostId(executionHostId)
  const runtimeId =
    host?.kind === 'runtime'
      ? lastVerifiedRuntimeStatus(state.runtimeStatusByEnvironmentId?.get(host.environmentId))
          ?.runtimeId
      : null
  const availability = readHostStructuredAgentAvailability(
    executionHostId,
    runtimeId,
    host?.kind === 'runtime' ? getRuntimeEnvironmentRevision(host.environmentId) : undefined
  )
  return pluginAgentStatus({
    agent,
    listed: readHostStructuredAgentsForRuntime(executionHostId, runtimeId),
    verdicts: availability.state === 'received' ? availability.byAgent : null
  })
}
