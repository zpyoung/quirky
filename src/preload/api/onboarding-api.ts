import type { NativeChatUpgradeTipVariant } from '../../shared/native-chat-upgrade-tip-audience'
import type { OnboardingState } from '../../shared/onboarding-state-types'

export type OnboardingApi = {
  get: () => Promise<OnboardingState>
  // Why: main merges the checklist field-by-field, so a partial checklist is fine.
  update: (
    updates: Partial<Omit<OnboardingState, 'checklist'>> & {
      checklist?: Partial<OnboardingState['checklist']>
    }
  ) => Promise<OnboardingState>
  /** Read-only: main decides the audience once, from the profile as saved before the chat upgrade. */
  getNativeChatUpgradeTipVariant: () => Promise<NativeChatUpgradeTipVariant>
  /** One-time notice for a profile that had Chat UI on; null when absent or already shown. */
  getChatProviderUpgradeNotice: () => Promise<'default-became-chat' | 'default-unchanged' | null>
  markChatProviderUpgradeNoticeShown: () => Promise<void>
}
