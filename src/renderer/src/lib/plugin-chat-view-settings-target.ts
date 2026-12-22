import { useAppStore } from '@/store'

export const PLUGIN_CHAT_VIEW_SETTINGS_ID = 'settings-plugin-chat-views'

/** Opens the Plugins settings page at the choice of chat view per agent. */
export function openPluginChatViewSettings(): void {
  const { openSettingsPage, openSettingsTarget } = useAppStore.getState()
  openSettingsPage()
  openSettingsTarget({ pane: 'plugins', repoId: null, sectionId: PLUGIN_CHAT_VIEW_SETTINGS_ID })
}
