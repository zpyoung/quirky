import { toAgentLaunchPreferences } from '../agent-launch-preferences'
import { sessionOptionValueIsValid } from '../agent-session-option-catalog'
import type { AgentLaunchPreferences } from '../agent-session-host-authority'
import type { SessionOptionValue } from '../native-chat-session-options'

const LEGACY_PREFERENCE_KEYS = new Set(['model', 'effort', 'mode'])

/**
 * `toAgentLaunchPreferences` plus the non-legacy session options as `optionValues`, for hosts that
 * negotiated launch overrides. An empty `optionValues` still tells the host to skip catalog defaults.
 */
export function toAgentLaunchPreferencesWithOptionValues(
  sessionOptions: Readonly<Record<string, unknown>> | null | undefined,
  options: { includeOptionValues?: boolean } = {}
): AgentLaunchPreferences | undefined {
  const preferences = toAgentLaunchPreferences(sessionOptions)
  if (!options.includeOptionValues) {
    return preferences
  }
  const optionValues: Record<string, SessionOptionValue> = Object.create(null)
  for (const [id, value] of Object.entries(sessionOptions ?? {})) {
    if (!LEGACY_PREFERENCE_KEYS.has(id) && sessionOptionValueIsValid(value)) {
      optionValues[id] = value
    }
  }
  return { ...preferences, optionValues }
}
