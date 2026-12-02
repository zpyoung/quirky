import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from './settings-search'

export const getChatProvidersSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  targetSectionId: 'chat-providers',
  title: translate('settings.chat.providers.title', 'Chat engines'),
  description: translate(
    'settings.chat.providers.description',
    'Engines offered in Chat’s picker. Doesn’t change what an agent’s own row opens.'
  ),
  keywords: [
    translate('settings.chat.providers.searchAgents', 'agents'),
    translate('settings.chat.providers.searchCli', 'CLI'),
    translate('settings.chat.providers.searchTerminal', 'terminal')
  ]
}))
