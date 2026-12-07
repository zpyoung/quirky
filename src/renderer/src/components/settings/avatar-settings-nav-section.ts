import { Bot } from 'lucide-react'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import type { SettingsNavSection } from '@/lib/settings-navigation-types'
import { translateSearchKeyword } from './settings-search-keywords'

export const getAvatarSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('components.avatar.settings.title', 'Avatar'),
    description: translate(
      'components.avatar.settings.description',
      'One always-on agent chat into everything running in Quirky.'
    ),
    keywords: [
      ...translateSearchKeyword('components.avatar.settings.keywordAvatar', 'avatar'),
      ...translateSearchKeyword('components.avatar.settings.keywordAssistant', 'assistant'),
      ...translateSearchKeyword('components.avatar.settings.keywordEngine', 'engine')
    ]
  }
])

/** The Avatar entry in the settings navigation; desktop only, since the avatar runs on the desktop host. */
export function getAvatarSettingsNavSections(isWebClient: boolean): SettingsNavSection[] {
  return isWebClient
    ? []
    : [
        {
          id: 'avatar',
          title: translate('components.avatar.settings.title', 'Avatar'),
          description: translate(
            'components.avatar.settings.description',
            'One always-on agent chat into everything running in Quirky.'
          ),
          icon: Bot,
          searchEntries: getAvatarSettingsSearchEntries(),
          group: 'capabilities'
        }
      ]
}
