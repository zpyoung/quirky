import {
  PI_BOLT_AGENT_ID,
  piBoltDefaultSettings,
  piBoltIsDefault
} from '../../../../shared/plugins/pi-bolt-agent-id'
import type { GlobalSettings } from '../../../../shared/global-settings-types'
import type { TuiAgent } from '../../../../shared/tui-agent'

/** Pi-Bolt in onboarding is a chat pick, never a TUI agent: the same shape the launch picker returns. */
export type PiBoltOnboardingSelection = { agent: 'chat'; engine: typeof PI_BOLT_AGENT_ID }

export type OnboardingAgentSelection = TuiAgent | PiBoltOnboardingSelection

export const PI_BOLT_ONBOARDING_SELECTION: PiBoltOnboardingSelection = {
  agent: 'chat',
  engine: PI_BOLT_AGENT_ID
}

export function isPiBoltOnboardingSelection(
  selection: OnboardingAgentSelection | null | undefined
): selection is PiBoltOnboardingSelection {
  return (
    typeof selection === 'object' &&
    selection !== null &&
    selection.agent === 'chat' &&
    selection.engine === PI_BOLT_AGENT_ID
  )
}

export function onboardingAgentSelectionsEqual(
  left: OnboardingAgentSelection | null | undefined,
  right: OnboardingAgentSelection | null | undefined
): boolean {
  if (isPiBoltOnboardingSelection(left) || isPiBoltOnboardingSelection(right)) {
    return isPiBoltOnboardingSelection(left) && isPiBoltOnboardingSelection(right)
  }
  return left === right
}

export function onboardingAgentSelectionFromSettings(
  settings: GlobalSettings | null | undefined
): OnboardingAgentSelection | null {
  if (piBoltIsDefault(settings)) {
    return PI_BOLT_ONBOARDING_SELECTION
  }
  const agent = settings?.defaultTuiAgent
  return agent && agent !== 'blank' ? agent : null
}

/**
 * The settings an onboarding agent choice writes. Pi-Bolt is chat-only: while this host can run it
 * (approved and available, see the picker roster), it becomes the chat default and any stale TUI
 * default stays inert behind `piBoltIsDefault`; while it cannot, no default is written for it
 * rather than persisting one this host cannot run. A TUI or blank choice clears a Pi-Bolt chat
 * default, so the choice the user sees is the default that applies.
 */
export function onboardingAgentSettingsUpdates(
  settings: GlobalSettings | null | undefined,
  selection: OnboardingAgentSelection | null,
  piBoltAvailable: boolean
): Partial<GlobalSettings> {
  if (isPiBoltOnboardingSelection(selection)) {
    return piBoltAvailable
      ? piBoltDefaultSettings(settings)
      : {
          defaultTuiAgent: 'blank',
          ...(piBoltIsDefault(settings) ? { defaultAgentOpensChat: false } : {})
        }
  }
  return {
    defaultTuiAgent: selection ?? 'blank',
    ...(piBoltIsDefault(settings) ? { defaultAgentOpensChat: false } : {})
  }
}
