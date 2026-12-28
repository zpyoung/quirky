import type {
  AgentLaunchOptionSelection,
  AgentLaunchOverrides
} from './fork-automation-launch-settings/agent-launch-overrides'
import { normalizeAgentLaunchOverrides } from './fork-automation-launch-settings/agent-launch-overrides'
import type { SessionOptionValue } from './native-chat-session-options'
import type { StructuredAgentId } from './agent-session-provider-handle'

export const AGENT_LAUNCH_PICKER_RUNTIME_CAPABILITY = 'agent-launch-picker.v1' as const

export type AgentLaunchDefaults = Partial<Record<StructuredAgentId, AgentLaunchOptionSelection>>

export function normalizeAgentLaunchDefault(
  value: unknown
): AgentLaunchOptionSelection | undefined {
  const selection = normalizeAgentLaunchOverrides(value)
  if (!selection?.model) {
    return undefined
  }
  const { model, optionValues } = selection
  const speed = optionValues?.serviceTier
  const effort = optionValues?.effort
  const fast = optionValues?.fastMode
  const options = {
    ...(typeof effort === 'string' ? { effort } : {}),
    ...(typeof fast === 'boolean' ? { fastMode: fast } : {}),
    ...(typeof speed === 'string' ? { serviceTier: speed } : {})
  }
  return Object.keys(options).length ? { model, optionValues: options } : { model }
}

/** A different explicit model does not inherit options selected for the old model. */
export function resolveAgentPickerOverrides(
  defaults: AgentLaunchOptionSelection | undefined,
  explicit: AgentLaunchOverrides | undefined
): AgentLaunchOverrides | undefined {
  if (!defaults?.model || (explicit?.model && explicit.model !== defaults.model)) {
    return explicit
  }
  return {
    model: defaults.model,
    optionValues: { ...defaults.optionValues, ...explicit?.optionValues },
    ...(explicit?.agentArgs ? { agentArgs: explicit.agentArgs } : {})
  }
}

export function setAgentPickerOption(
  overrides: AgentLaunchOverrides | undefined,
  id: string,
  value: SessionOptionValue | undefined
): AgentLaunchOverrides {
  const optionValues = { ...overrides?.optionValues }
  if (value === undefined) {
    delete optionValues[id]
  } else {
    optionValues[id] = value
  }
  return { ...overrides, optionValues }
}
