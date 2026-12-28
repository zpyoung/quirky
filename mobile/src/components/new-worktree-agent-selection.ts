import type { TuiAgent } from '../../../src/shared/tui-agent'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import type { AgentSessionRegisteredAgent } from '../../../src/shared/agent-session-registered-agents'
import { MOBILE_AGENT_CATALOG } from '../tasks/mobile-agent-catalog'
import { isMobileTuiAgentEnabled } from '../tasks/mobile-tui-agents'
import {
  pickWorkspaceAgent,
  piBoltIsDefaultChoice,
  piBoltProviderEnabled
} from '../tasks/workspace-agent-selection'

export type NewWorktreeRuntimeSettings = {
  defaultTuiAgent?: TuiAgent | 'blank' | null
  disabledTuiAgents?: TuiAgent[]
  newChatEngine?: unknown
  defaultAgentOpensChat?: unknown
  nativeChatProviders?: Record<string, unknown>
  agentLaunchDefaults?: Record<string, unknown>
}

export type NewWorktreeAgentOption = {
  id: TuiAgent | '__blank__' | '__pi_bolt__'
  label: string
  faviconDomain?: string
}

/** The Pi-Bolt pick's sentinel id; launches map it to the canonical plugin agent. */
export const NEW_WORKTREE_PI_BOLT_AGENT: NewWorktreeAgentOption = {
  id: '__pi_bolt__',
  label: 'Pi-Bolt'
}

/** The icon a pick draws: Pi-Bolt's is registered under its canonical plugin id. */
export function newWorktreeAgentIconId(agent: NewWorktreeAgentOption): string {
  return agent.id === '__pi_bolt__' ? PI_BOLT_AGENT_ID : agent.id
}

/** Pi-Bolt's picker entry when the host roster lists the canonical plugin and chat leaves it on. */
export function piBoltNewWorktreeOption(
  settings: NewWorktreeRuntimeSettings | null,
  registeredAgents: readonly AgentSessionRegisteredAgent[] | null | undefined
): NewWorktreeAgentOption | null {
  const row = registeredAgents?.find((candidate) => candidate.agent === PI_BOLT_AGENT_ID)
  if (!row || !piBoltProviderEnabled(settings ?? {})) {
    return null
  }
  return { id: '__pi_bolt__', label: row.displayName ?? 'Pi-Bolt' }
}

export const NEW_WORKTREE_AGENT_OPTIONS: NewWorktreeAgentOption[] = MOBILE_AGENT_CATALOG

export const NEW_WORKTREE_BLANK_AGENT: NewWorktreeAgentOption = {
  id: '__blank__',
  label: 'Blank Terminal'
}

export function newWorktreeAgentOptionFor(id: string | null | undefined): NewWorktreeAgentOption {
  if (id === 'blank' || id === '__blank__') {
    return NEW_WORKTREE_BLANK_AGENT
  }
  if (id === '__pi_bolt__' || id === PI_BOLT_AGENT_ID) {
    return NEW_WORKTREE_PI_BOLT_AGENT
  }
  return NEW_WORKTREE_AGENT_OPTIONS.find((agent) => agent.id === id) ?? NEW_WORKTREE_BLANK_AGENT
}

export function pickPreferredNewWorktreeAgent(
  settings: NewWorktreeRuntimeSettings | null,
  detectedAgentIds: Set<string> | null,
  piBoltOption?: NewWorktreeAgentOption | null
): NewWorktreeAgentOption {
  if (piBoltOption && piBoltIsDefaultChoice(settings ?? {}, true)) {
    return piBoltOption
  }
  return newWorktreeAgentOptionFor(
    pickWorkspaceAgent(
      {
        defaultTuiAgent: settings?.defaultTuiAgent,
        disabledTuiAgents: settings?.disabledTuiAgents
      },
      detectedAgentIds
    )
  )
}

function isSelectableAgent(
  agent: NewWorktreeAgentOption,
  settings: NewWorktreeRuntimeSettings | null,
  detectedAgentIds: Set<string> | null,
  piBoltOption?: NewWorktreeAgentOption | null
): boolean {
  if (agent.id === '__blank__') {
    return true
  }
  if (agent.id === '__pi_bolt__') {
    return piBoltOption !== null && piBoltOption !== undefined
  }
  if (!isMobileTuiAgentEnabled(agent.id, settings?.disabledTuiAgents)) {
    return false
  }
  return detectedAgentIds === null || detectedAgentIds.has(agent.id)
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
  if (!visible) {
    return { selectedAgent, agentOverridden }
  }

  const preferred = pickPreferredNewWorktreeAgent(runtimeSettings, detectedAgentIds, piBoltOption)
  if (!agentOverridden) {
    return { selectedAgent: preferred, agentOverridden: false }
  }

  if (
    detectedAgentIds !== null &&
    !isSelectableAgent(selectedAgent, runtimeSettings, detectedAgentIds, piBoltOption)
  ) {
    return { selectedAgent: preferred, agentOverridden: false }
  }

  return { selectedAgent, agentOverridden: true }
}
