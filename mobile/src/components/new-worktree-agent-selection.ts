import type { TuiAgent } from '../../../src/shared/tui-agent'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import { MOBILE_AGENT_CATALOG } from '../tasks/mobile-agent-catalog'
import {
  normalizeWorkspaceAgent,
  pickWorkspaceAgent,
  resolveWorkspaceAgentSelection
} from '../tasks/workspace-agent-selection'

export type NewWorktreeRuntimeSettings = {
  defaultTuiAgent?: TuiAgent | 'blank' | null
  disabledTuiAgents?: TuiAgent[]
  newChatEngine?: unknown
  defaultAgentOpensChat?: unknown
  nativeChatProviders?: Record<string, unknown>
}

export type NewWorktreeAgentOption = {
  id: TuiAgent | '__blank__' | 'pi-bolt'
  label: string
  faviconDomain?: string
}

/** The icon a pick draws: Pi-Bolt's is registered under its canonical plugin id. */
export function newWorktreeAgentIconId(agent: NewWorktreeAgentOption): string {
  return agent.id === 'pi-bolt' ? PI_BOLT_AGENT_ID : agent.id
}

export const NEW_WORKTREE_AGENT_OPTIONS = MOBILE_AGENT_CATALOG

export const NEW_WORKTREE_BLANK_AGENT: NewWorktreeAgentOption = {
  id: '__blank__',
  label: 'Blank Terminal'
}

export function newWorktreeAgentOptionFor(id: string | null | undefined): NewWorktreeAgentOption {
  if (id === 'blank' || id === '__blank__') {
    return NEW_WORKTREE_BLANK_AGENT
  }
  return NEW_WORKTREE_AGENT_OPTIONS.find((agent) => agent.id === id) ?? NEW_WORKTREE_BLANK_AGENT
}

export function pickPreferredNewWorktreeAgent(
  settings: NewWorktreeRuntimeSettings | null,
  detectedAgentIds: Set<string> | null
): NewWorktreeAgentOption {
  return newWorktreeAgentOptionFor(pickWorkspaceAgent(settings ?? {}, detectedAgentIds))
}

export function resolveNewWorktreeAgentSelection({
  visible,
  selectedAgent,
  agentOverridden,
  runtimeSettings,
  detectedAgentIds,
  piBoltOption
}: {
  visible: boolean
  selectedAgent: NewWorktreeAgentOption
  agentOverridden: boolean
  runtimeSettings: NewWorktreeRuntimeSettings | null
  detectedAgentIds: Set<string> | null
  piBoltOption?: NewWorktreeAgentOption | null
}): { selectedAgent: NewWorktreeAgentOption; agentOverridden: boolean } {
  const { agent, overridden } = resolveWorkspaceAgentSelection({
    selectionActive: visible,
    settings: runtimeSettings ?? {},
    detectedAgentIds,
    agent: normalizeWorkspaceAgent(selectedAgent.id),
    overridden: agentOverridden,
    piBoltAvailable: !!piBoltOption
  })
  return {
    selectedAgent:
      agent === 'pi-bolt' ? (piBoltOption ?? selectedAgent) : newWorktreeAgentOptionFor(agent),
    agentOverridden: overridden
  }
}
