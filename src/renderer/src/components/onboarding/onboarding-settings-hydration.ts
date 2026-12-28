import type { GlobalSettings } from '../../../../shared/global-settings-types'
import {
  onboardingAgentSelectionFromSettings,
  onboardingAgentSelectionsEqual,
  type OnboardingAgentSelection
} from './onboarding-agent-selection'

export type OnboardingSettingsHydrationUpdate = {
  settingsHydrated: boolean
  theme?: GlobalSettings['theme']
  selectedAgent?: OnboardingAgentSelection
}

export function resolveOnboardingSettingsHydration({
  settings,
  settingsHydrated,
  themeInteracted,
  agentInteracted,
  currentTheme,
  currentAgent
}: {
  settings: GlobalSettings | null
  settingsHydrated: boolean
  themeInteracted: boolean
  agentInteracted: boolean
  currentTheme: GlobalSettings['theme']
  currentAgent: OnboardingAgentSelection | null
}): OnboardingSettingsHydrationUpdate | null {
  if (!settings || settingsHydrated) {
    return null
  }

  const update: OnboardingSettingsHydrationUpdate = {
    settingsHydrated: true
  }

  if (!themeInteracted && currentTheme !== settings.theme) {
    update.theme = settings.theme
  }

  const settingsAgent = onboardingAgentSelectionFromSettings(settings)
  if (
    !agentInteracted &&
    settingsAgent !== null &&
    !onboardingAgentSelectionsEqual(currentAgent, settingsAgent)
  ) {
    update.selectedAgent = settingsAgent
  }

  return update
}
