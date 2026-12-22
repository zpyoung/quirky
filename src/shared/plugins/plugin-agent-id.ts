import { sha256 } from '../sha256'

export const PLUGIN_AGENT_HARNESS_ID_PATTERN = /^[a-z][a-z0-9-]{0,26}$/
const PLUGIN_AGENT_ID_PATTERN = /^[a-z][a-z0-9-]{0,26}-p[0-9a-f]{10}$/

/** The id a plugin's agent is registered under: the same on every host, and at most 39 characters
 *  for a harness id matching `PLUGIN_AGENT_HARNESS_ID_PATTERN`. */
export function pluginAgentId(pluginKey: string, harnessId: string): string {
  const digest = sha256(new TextEncoder().encode(`${pluginKey}/${harnessId}`))
  const hex = Array.from(digest.subarray(0, 5), (byte) => byte.toString(16).padStart(2, '0'))
  return `${harnessId}-p${hex.join('')}`
}

/** The harness id inside a plugin agent id: what to call an agent nothing has named. */
export function pluginAgentHarnessId(agentId: string): string {
  return agentId.slice(0, agentId.lastIndexOf('-p'))
}

/** Whether `value` has the shape of a plugin agent id, which no built-in agent id has. */
export function isPluginAgentId(value: unknown): value is string {
  return typeof value === 'string' && PLUGIN_AGENT_ID_PATTERN.test(value)
}
