import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { SettingsSearchEntry } from './settings-search'

export const getBrainstormInstructionsSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    targetSectionId: 'chat-brainstorm-instructions',
    title: translate('settings.chat.brainstorm.title', 'Brainstorm instructions'),
    description: translate(
      'settings.chat.brainstorm.description',
      'Added to every brainstorm you start, on top of the built-in process. Applies to all agents and projects.'
    ),
    keywords: [
      translate('settings.chat.brainstorm.searchBrainstorm', 'brainstorm'),
      translate('settings.chat.brainstorm.searchSpec', 'spec'),
      translate('settings.chat.brainstorm.searchPrompt', 'prompt')
    ]
  })
)
