import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from './settings-search'

export const getNewChatEngineSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'chat-new-chat-engine',
  title: translate('settings.chat.newChatEngine.title', 'New chats start on'),
  description: translate(
    'settings.chat.newChatEngine.description',
    'Engine and model a new chat opens with. You can change it in the composer before the first send.'
  ),
  keywords: [
    translate('settings.chat.newChatEngine.searchEngine', 'engine'),
    translate('settings.chat.newChatEngine.searchModel', 'model'),
    translate('settings.chat.newChatEngine.searchDefault', 'default')
  ]
}))
