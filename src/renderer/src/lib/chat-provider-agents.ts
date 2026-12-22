import { useSyncExternalStore } from 'react'
import type { StructuredAgentId } from '../../../shared/agent-session-provider-handle'
import { isPluginAgentId } from '../../../shared/plugins/plugin-agent-id'
import type { TuiAgent } from '../../../shared/tui-agent'
import { isTuiAgent } from '../../../shared/tui-agent-config'
import {
  hostStructuredAgentsVersion,
  readHostStructuredAgents,
  subscribeHostStructuredAgents,
  type HostStructuredAgentsStatuses
} from '@/runtime/host-structured-agents'

const BUILT_IN_CHAT_AGENTS: readonly TuiAgent[] = ['claude', 'codex']

/** Whether a host-listed id names an agent a chat can be offered on. */
export function isChatEngineId(value: unknown): value is StructuredAgentId {
  return isTuiAgent(value) || isPluginAgentId(value)
}

/** Claude and Codex, which every chat host runs, then the other agents a host registered for chat. */
export function chatProviderAgents(
  executionHostId: string,
  statuses: HostStructuredAgentsStatuses
): StructuredAgentId[] {
  const registered = readHostStructuredAgents(executionHostId, statuses) ?? []
  return [
    ...new Set([
      ...BUILT_IN_CHAT_AGENTS,
      ...registered.map((row) => row.agent).filter(isChatEngineId)
    ])
  ]
}

/** Re-renders the caller whenever a host's chat agent list changes. */
export function useHostStructuredAgentsVersion(): number {
  return useSyncExternalStore(
    subscribeHostStructuredAgents,
    hostStructuredAgentsVersion,
    hostStructuredAgentsVersion
  )
}
