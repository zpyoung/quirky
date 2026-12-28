import type { TuiAgent } from '../../../src/shared/tui-agent'
import { PI_BOLT_AGENT_ID } from '../../../src/shared/plugins/pi-bolt-agent-id'
import { narrowStructuredLaunchSeedOptions } from '../../../src/shared/native-chat-session-option-defaults'
import { normalizeAgentLaunchDefault } from '../../../src/shared/agent-launch-picker-defaults'
import {
  filterEnabledMobileTuiAgents,
  isMobileTuiAgent,
  isMobileTuiAgentEnabled,
  MOBILE_TUI_AGENT_AUTO_PICK_ORDER,
  MOBILE_TUI_AGENT_LABELS,
  pickMobileTuiAgent
} from './mobile-tui-agents'

/** The direct Pi-Bolt pick. A sentinel, never a wire id: launches map it to the canonical plugin agent. */
export const PI_BOLT_WORKSPACE_CHOICE = 'pi-bolt'

export type WorkspaceAgentChoice = TuiAgent | 'blank' | 'pi-bolt'

type WorkspaceAgentSettings = {
  defaultTuiAgent?: TuiAgent | 'blank' | null
  disabledTuiAgents?: unknown
  newChatEngine?: unknown
  defaultAgentOpensChat?: unknown
  nativeChatProviders?: Record<string, unknown>
  agentLaunchDefaults?: Record<string, unknown>
}

/** Whether the owner's Chat engines setting leaves Pi-Bolt on. */
export function piBoltProviderEnabled(settings: WorkspaceAgentSettings): boolean {
  return settings.nativeChatProviders?.[PI_BOLT_AGENT_ID] !== false
}

/** Pi-Bolt's chat seed for older hosts: only its normalized saved launch-picker model and
 *  effort. Nothing else is ever sent as an explicit pick. */
export type PiBoltLaunchSeedSettings = {
  agentLaunchDefaults?: Record<string, unknown>
}

export function piBoltLaunchSeed(
  settings: PiBoltLaunchSeedSettings
): Record<string, string> | undefined {
  const selection = normalizeAgentLaunchDefault(settings.agentLaunchDefaults?.[PI_BOLT_AGENT_ID])
  if (!selection?.model) {
    return undefined
  }
  return narrowStructuredLaunchSeedOptions({
    model: selection.model,
    effort: selection.optionValues?.effort
  })
}

/** Pi-Bolt is the default pick when the owner chose it for new chats and chats open by default. */
export function piBoltIsDefaultChoice(
  settings: WorkspaceAgentSettings,
  piBoltAvailable: boolean
): boolean {
  if (!piBoltAvailable || !piBoltProviderEnabled(settings)) {
    return false
  }
  if (settings.defaultAgentOpensChat !== true) {
    return false
  }
  const engine = settings.newChatEngine
  return (
    typeof engine === 'object' &&
    engine !== null &&
    'agent' in engine &&
    engine.agent === PI_BOLT_AGENT_ID
  )
}

export type WorkspaceAgentSelectionState = {
  agent: WorkspaceAgentChoice | null
  overridden: boolean
}

type ResolveWorkspaceAgentSelectionArgs = WorkspaceAgentSelectionState & {
  selectionActive: boolean
  settings: WorkspaceAgentSettings
  detectedAgentIds: Set<string> | null
  piBoltAvailable?: boolean
}

export function workspaceAgentLabel(agent: WorkspaceAgentChoice): string {
  if (agent === 'blank') {
    return 'Blank Terminal'
  }
  if (agent === 'pi-bolt') {
    return 'Pi-Bolt'
  }
  return MOBILE_TUI_AGENT_LABELS[agent]
}

export function normalizeWorkspaceAgent(value: unknown): WorkspaceAgentChoice | null {
  if (value === 'blank' || value === '__blank__') {
    return 'blank'
  }
  if (value === 'pi-bolt' || value === PI_BOLT_AGENT_ID) {
    return 'pi-bolt'
  }
  return isMobileTuiAgent(value) ? value : null
}

export function pickWorkspaceAgent(
  settings: WorkspaceAgentSettings,
  detectedAgentIds: Set<string> | null,
  options?: { piBoltAvailable?: boolean }
): WorkspaceAgentChoice {
  if (piBoltIsDefaultChoice(settings, options?.piBoltAvailable === true)) {
    return 'pi-bolt'
  }
  const rawPreferred = normalizeWorkspaceAgent(settings.defaultTuiAgent)
  const preferred = rawPreferred === 'pi-bolt' ? null : rawPreferred
  if (preferred === 'blank') {
    return preferred
  }
  const disabled = settings.disabledTuiAgents
  const enabledAutoPickOrder = filterEnabledMobileTuiAgents(
    MOBILE_TUI_AGENT_AUTO_PICK_ORDER,
    disabled
  )
  if (detectedAgentIds === null) {
    return preferred && isMobileTuiAgentEnabled(preferred, disabled)
      ? preferred
      : (enabledAutoPickOrder[0] ?? 'blank')
  }
  const detectedAgents = enabledAutoPickOrder.filter((agent) => detectedAgentIds.has(agent))
  return pickMobileTuiAgent(preferred, detectedAgents, disabled) ?? 'blank'
}

export function filterWorkspaceAgents(agents: readonly TuiAgent[], disabled?: unknown): TuiAgent[] {
  return filterEnabledMobileTuiAgents(agents, disabled)
}

export function isWorkspaceAgentEnabled(agent: TuiAgent, disabled?: unknown): boolean {
  return isMobileTuiAgentEnabled(agent, disabled)
}

export function resolveWorkspaceAgentSelection({
  selectionActive,
  settings,
  detectedAgentIds,
  agent,
  overridden,
  piBoltAvailable
}: ResolveWorkspaceAgentSelectionArgs): WorkspaceAgentSelectionState {
  const current = { agent, overridden }
  if (!selectionActive) {
    return current
  }

  const pickedAgent = pickWorkspaceAgent(settings, detectedAgentIds, { piBoltAvailable })
  if (!overridden) {
    return agent === pickedAgent ? current : { agent: pickedAgent, overridden: false }
  }

  if (
    detectedAgentIds === null ||
    !agent ||
    agent === 'blank' ||
    (agent === 'pi-bolt' && piBoltAvailable === true && piBoltProviderEnabled(settings)) ||
    (agent !== 'pi-bolt' &&
      detectedAgentIds.has(agent) &&
      isWorkspaceAgentEnabled(agent, settings.disabledTuiAgents))
  ) {
    return current
  }

  return { agent: pickedAgent, overridden: false }
}
