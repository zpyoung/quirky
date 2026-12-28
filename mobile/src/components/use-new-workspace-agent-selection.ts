import { useEffect, useState } from 'react'
import { useOptionalHostProtocolGates } from './host-protocol-gates-context'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../../src/shared/protocol-version'
import { registeredAgentsRead } from '../session/mobile-registered-agents-operations'
import type { RpcClient } from '../transport/rpc-client'
import { taskRepoClient } from '../tasks/task-repo-host-routing'
import { piBoltProviderEnabled } from '../tasks/workspace-agent-selection'
import { isMobileTuiAgentEnabled } from '../tasks/mobile-tui-agents'
import {
  NEW_WORKTREE_AGENT_OPTIONS,
  NEW_WORKTREE_BLANK_AGENT,
  resolveNewWorktreeAgentSelection,
  type NewWorktreeAgentOption,
  type NewWorktreeRuntimeSettings
} from './new-worktree-agent-selection'

/** Workspaces and task drawers must use the selected repository's roster, never another host's. */
export function useWorkspacePiBolt(
  client: RpcClient | null,
  repo: (Parameters<typeof taskRepoClient>[1] & { connectionId?: string | null }) | null,
  settings: NewWorktreeRuntimeSettings | null
) {
  const caps = useOptionalHostProtocolGates()?.hostCapabilities
  const owner =
    client &&
    repo &&
    !repo.connectionId &&
    piBoltProviderEnabled(settings ?? {}) &&
    caps?.includes(STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY)
      ? repo
      : null
  const [listed, setListed] = useState<{
    client: RpcClient
    owner: typeof repo
    label: string
  } | null>(null)
  useEffect(() => {
    if (!owner || !client) {
      return
    }
    let stale = false
    void registeredAgentsRead
      .request(taskRepoClient(client, owner))
      .then((reply) => {
        if (stale) {
          return
        }
        const verdict = registeredAgentsRead.interpret(reply)
        const entry =
          verdict.accepted && verdict.value?.find((row) => row.agent === PI_BOLT_AGENT_ID)
        setListed(entry ? { client, owner, label: entry.displayName ?? 'Pi-Bolt' } : null)
      })
      .catch(() => {
        if (!stale) {
          setListed(null)
        }
      })
    return () => {
      stale = true
    }
  }, [client, owner])
  return owner && listed?.owner === owner && listed.client === client
    ? { id: 'pi-bolt' as const, label: listed.label }
    : null
}

export function useNewWorkspaceAgentSelection(args: {
  visible: boolean
  runtimeSettings: NewWorktreeRuntimeSettings | null
  detectedAgentIds: Set<string> | null
  piBoltOption?: NewWorktreeAgentOption | null
}): {
  selectedAgent: NewWorktreeAgentOption
  setSelectedAgent: (agent: NewWorktreeAgentOption) => void
  setAgentOverridden: (overridden: boolean) => void
  pickerAgentOptions: NewWorktreeAgentOption[]
} {
  const [selectedAgentState, setSelectedAgent] = useState<NewWorktreeAgentOption>(
    NEW_WORKTREE_AGENT_OPTIONS[0]!
  )
  const [agentOverriddenState, setAgentOverridden] = useState(false)
  const resolution = resolveNewWorktreeAgentSelection({
    visible: args.visible,
    selectedAgent: selectedAgentState,
    agentOverridden: agentOverriddenState,
    runtimeSettings: args.runtimeSettings,
    detectedAgentIds: args.detectedAgentIds,
    piBoltOption: args.piBoltOption
  })
  if (
    selectedAgentState.id !== resolution.selectedAgent.id ||
    agentOverriddenState !== resolution.agentOverridden
  ) {
    setSelectedAgent(resolution.selectedAgent)
    setAgentOverridden(resolution.agentOverridden)
  }
  const visibleAgentOptions = NEW_WORKTREE_AGENT_OPTIONS.filter(
    (agent) =>
      (args.detectedAgentIds === null || args.detectedAgentIds.has(agent.id)) &&
      isMobileTuiAgentEnabled(agent.id, args.runtimeSettings?.disabledTuiAgents)
  )
  return {
    selectedAgent: resolution.selectedAgent,
    setSelectedAgent,
    setAgentOverridden,
    pickerAgentOptions: [
      ...(args.piBoltOption ? [args.piBoltOption] : []),
      ...visibleAgentOptions,
      NEW_WORKTREE_BLANK_AGENT
    ]
  }
}
