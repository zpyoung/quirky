import { ipcMain } from 'electron'
import { sanitizeOnboardingUpdate, type Store } from '../persistence'
import type { OnboardingState } from '../../shared/onboarding-state-types'
import type { NativeChatUpgradeTipVariant } from '../../shared/native-chat-upgrade-tip-audience'

export function registerOnboardingHandlers(store: Store): void {
  ipcMain.removeHandler('onboarding:get')
  ipcMain.removeHandler('onboarding:update')
  ipcMain.removeHandler('onboarding:getNativeChatUpgradeTipVariant')
  ipcMain.removeHandler('onboarding:getChatProviderUpgradeNotice')
  ipcMain.removeHandler('onboarding:markChatProviderUpgradeNoticeShown')

  ipcMain.handle('onboarding:get', (): OnboardingState => store.getOnboarding())
  // Why: never trust renderer input — a compromised/buggy caller could send
  // unknown keys or wrong-typed values that would poison persisted state.
  // Run every update through the shared whitelist sanitizer.
  ipcMain.handle('onboarding:update', (_event, updates: unknown): OnboardingState => {
    return store.updateOnboarding(sanitizeOnboardingUpdate(updates))
  })
  ipcMain.handle('onboarding:getNativeChatUpgradeTipVariant', (): NativeChatUpgradeTipVariant =>
    store.getNativeChatUpgradeTipVariant()
  )
  ipcMain.handle('onboarding:getChatProviderUpgradeNotice', () =>
    store.getChatProviderUpgradeNotice()
  )
  ipcMain.handle('onboarding:markChatProviderUpgradeNoticeShown', (): void => {
    store.markChatProviderUpgradeNoticeShown()
  })
}
