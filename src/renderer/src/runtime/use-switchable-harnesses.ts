import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { AgentSessionCapabilities } from '../../../shared/agent-session-capabilities'
import type { AgentSessionRegisteredAgent } from '../../../shared/agent-session-registered-agents'
import { LOCAL_EXECUTION_HOST_ID, toRuntimeExecutionHostId } from '../../../shared/execution-host'
import { STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY } from '../../../shared/protocol-version'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { lastVerifiedRuntimeStatus } from '../../../shared/runtime-host-status'
import { chatEnginesNeedingHostUpdate } from '../../../shared/structured-agent-session-surface-capabilities'
import { useHostStructuredAgentsVersion } from '@/lib/chat-provider-agents'
import { pluginAgentStatus, type PluginAgentStatus } from '@/lib/plugin-agent-status'
import { useAppStore } from '@/store'
import type { HostStructuredAgentAvailability } from './host-structured-agent-availability'
import { readHostStructuredAgentsForRuntime } from './host-structured-agents'
import { getRuntimeEnvironmentRevision } from './runtime-environment-revision'
import { useStructuredAgentSessionHostCapability } from './structured-agent-session-host-capability'
import { useHostStructuredAgentAvailability } from './use-host-structured-agent-availability'

export type SwitchableHarnessReason =
  | 'not-installed'
  | 'signed-out'
  | 'not-on-host'
  | 'host-update'
  | 'check-failed'

export type SwitchableHarness = {
  agent: string
  state: 'available' | 'unavailable'
  reason: SwitchableHarnessReason | null
  /** What the host registered for the agent; null until it has listed it. */
  capabilities: AgentSessionCapabilities | null
  /** Why a plugin's agent can't run; absent for built-ins and for one that can. */
  pluginStatus?: PluginAgentStatus
}

const BUILT_IN_HARNESSES = ['claude', 'codex'] as const

/** The host's free refusal words as the closed set the picker words; anything else is a failed check. */
export function switchableHarnessReason(reason: string | undefined): SwitchableHarnessReason {
  switch (reason) {
    case 'agent':
    case 'not-installed':
      return 'not-installed'
    case 'signed-out':
    case 'not-signed-in':
      return 'signed-out'
    case 'not-on-host':
      return 'not-on-host'
    case undefined:
    default:
      return 'check-failed'
  }
}

/**
 * The harnesses a chat's host can switch it to, built-ins first. An agent the host's health snapshot
 * refuses, or leaves out of a snapshot it did send, is unavailable; one it could not check, or has
 * not yet reported on, stays available and the switch's own admission decides.
 */
export function buildSwitchableHarnesses(input: {
  registered: readonly AgentSessionRegisteredAgent[] | undefined
  availability: HostStructuredAgentAvailability | null
  unsupportedEngines?: readonly string[]
}): SwitchableHarness[] {
  const snapshot = input.availability?.state === 'received' ? input.availability.byAgent : null
  const registeredByAgent = new Map((input.registered ?? []).map((row) => [row.agent, row]))
  const listed = [...new Set([...registeredByAgent.keys(), ...(snapshot?.keys() ?? [])])]
  // A host also reports agents it no longer runs, so their chats can say why; none is a target.
  const running = listed.filter(
    (agent) => registeredByAgent.has(agent) || snapshot?.get(agent)?.detail?.kind !== 'plugin-off'
  )
  const agents = running.length > 0 ? running : [...BUILT_IN_HARNESSES]
  const isBuiltIn = (agent: string): boolean => BUILT_IN_HARNESSES.some((name) => name === agent)
  const ordered = [
    ...BUILT_IN_HARNESSES.filter((name) => agents.includes(name)),
    ...agents.filter((agent) => !isBuiltIn(agent))
  ]
  const harnesses = ordered.map((agent): SwitchableHarness => {
    const pluginStatus = pluginAgentStatus({
      agent,
      listed: input.registered,
      verdicts: snapshot
    })
    if (pluginStatus) {
      return {
        agent,
        state: 'unavailable',
        reason: switchableHarnessReason(snapshot?.get(agent) ? 'agent' : 'not-on-host'),
        capabilities: registeredByAgent.get(agent)?.capabilities ?? null,
        pluginStatus
      }
    }
    const capabilities = registeredByAgent.get(agent)?.capabilities ?? null
    if (!snapshot) {
      return { agent, state: 'available', reason: null, capabilities }
    }
    const verdict = snapshot.get(agent)
    if (!verdict) {
      return { agent, state: 'unavailable', reason: 'not-on-host', capabilities }
    }
    return verdict.state === 'refused'
      ? {
          agent,
          state: 'unavailable',
          reason: switchableHarnessReason(verdict.reason),
          capabilities
        }
      : { agent, state: 'available', reason: null, capabilities }
  })
  for (const agent of input.unsupportedEngines ?? []) {
    if (!agents.includes(agent)) {
      harnesses.push({ agent, state: 'unavailable', reason: 'host-update', capabilities: null })
    }
  }
  return harnesses
}

/**
 * What `target`'s host has said about its agents: its list, its health snapshot and its
 * capabilities. `hold` keeps the health stream open while the caller is on screen; without it the
 * last snapshot is still read.
 */
export function useHostAgentRoster(
  target: RuntimeClientTarget,
  options: { hold?: boolean } = {}
): {
  registered: readonly AgentSessionRegisteredAgent[] | undefined
  availability: HostStructuredAgentAvailability | null
  capabilities: readonly string[] | undefined
} {
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const executionHostId =
    environmentId === null ? LOCAL_EXECUTION_HOST_ID : toRuntimeExecutionHostId(environmentId)
  const facts = useAppStore(
    useShallow((state) => {
      const status =
        environmentId === null ? undefined : state.runtimeStatusByEnvironmentId.get(environmentId)
      const verified = lastVerifiedRuntimeStatus(status)
      return {
        runtimeId: environmentId === null ? null : verified?.runtimeId,
        capabilities: verified?.capabilities,
        contact: `${status?.connectionGeneration}:${status?.hostContactEpoch}`
      }
    })
  )
  useHostStructuredAgentsVersion()
  const publishesAvailability = useStructuredAgentSessionHostCapability(
    target,
    STRUCTURED_AGENT_SESSION_AVAILABILITY_RUNTIME_CAPABILITY
  )
  const availability = useHostStructuredAgentAvailability(
    publishesAvailability
      ? {
          executionHostId,
          runtimeId: facts.runtimeId,
          pairingRevision:
            environmentId === null ? undefined : getRuntimeEnvironmentRevision(environmentId),
          contact: facts.contact,
          hold: options.hold === true
        }
      : null
  )
  return {
    registered: readHostStructuredAgentsForRuntime(executionHostId, facts.runtimeId),
    availability,
    capabilities: facts.capabilities
  }
}

/**
 * The harnesses a chat's host can switch it to, with whether each can take a switch now and what
 * each supports. `hold` is as for `useHostAgentRoster`.
 */
export function useSwitchableHarnesses(
  target: RuntimeClientTarget,
  options: { hold?: boolean } = {}
): SwitchableHarness[] {
  const { registered, availability, capabilities } = useHostAgentRoster(target, options)
  return useMemo(
    () =>
      buildSwitchableHarnesses({
        registered,
        availability,
        unsupportedEngines: capabilities ? chatEnginesNeedingHostUpdate(capabilities) : undefined
      }),
    [registered, availability, capabilities]
  )
}
