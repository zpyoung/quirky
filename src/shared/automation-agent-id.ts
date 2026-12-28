import type { StructuredAgentId } from './agent-session-provider-handle'
import { PI_BOLT_AGENT_ID } from './plugins/pi-bolt-agent-id'
import type { TuiAgent } from './tui-agent'
import { isTuiAgent } from './tui-agent-config'

/**
 * An automation's stored agent: a terminal automation stores its TUI agent, a chat
 * automation stores its engine. Pi-Bolt's plugin id is the one non-TUI value an
 * automation may store, and only as a chat engine — never a terminal/CLI launch.
 * Runtime validation (`isAutomationAgentId`) is what narrows it; terminal paths
 * must still narrow with `isTuiAgent` before launching.
 */
export type AutomationAgentId = TuiAgent | StructuredAgentId

/** Whether `value` is Quirky's canonical Pi-Bolt plugin agent (never a title or stock Pi). */
export function isPiBoltAutomationAgentId(value: unknown): value is typeof PI_BOLT_AGENT_ID {
  return value === PI_BOLT_AGENT_ID
}

/** Whether `value` may be stored as an automation's agent: a TUI agent, or Pi-Bolt as chat. */
export function isAutomationAgentId(value: unknown): value is AutomationAgentId {
  return isTuiAgent(value) || value === PI_BOLT_AGENT_ID
}

/** Whether a stored automation record satisfies the Pi-Bolt chat-only rule. */
export function hasValidAutomationAgentSurface(automation: {
  agentId: unknown
  launchSurface?: unknown
}): boolean {
  if (!isAutomationAgentId(automation.agentId)) {
    return false
  }
  return automation.agentId !== PI_BOLT_AGENT_ID || automation.launchSurface === 'chat'
}
