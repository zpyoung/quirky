import { useAppStore } from '@/store'

export const CHAT_PLUGIN_SETTINGS_ROW_ID = 'settings-chat-plugin'

/** Opens the Plugins settings page scrolled to the Chat row. */
export function openChatPluginSettings(): void {
  const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
  openSettingsPage()
  openSettingsTarget({ pane: 'plugins', repoId: null, sectionId: CHAT_PLUGIN_SETTINGS_ROW_ID })
}
