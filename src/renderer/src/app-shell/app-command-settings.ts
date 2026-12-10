import { isPairedWebClientWindow } from '@/lib/desktop-window-chrome'
import type { KeybindingActionId } from '../../../shared/keybindings'
import { useAppStore } from '../store'

type SettingsCommandContext = {
  claim: (actionId: KeybindingActionId, run: () => void) => boolean
  decline: (actionId: KeybindingActionId, reason: string) => false
}

export const SETTINGS_COMMAND_FACTORIES = {
  'app.settings':
    ({ claim }: SettingsCommandContext) =>
    () =>
      claim('app.settings', () => useAppStore.getState().openSettingsPage()),
  'view.plugins':
    ({ claim, decline }: SettingsCommandContext) =>
    () =>
      isPairedWebClientWindow()
        ? decline('view.plugins', 'Plugins settings is only available in the desktop app')
        : claim('view.plugins', () => {
            const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
            openSettingsTarget({ pane: 'plugins', repoId: null })
            openSettingsPage()
          })
}
