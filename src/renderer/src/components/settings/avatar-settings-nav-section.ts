import { Bot } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { SettingsNavSection } from '@/lib/settings-navigation-types'
import { catalog } from './settings-search-catalog'

export const getAvatarSettingsSearchEntries = catalog('components.avatar.settings.', [
  {
    title: ['title', 'Avatar'],
    description: ['description', 'One always-on agent chat into everything running in Quirky.'],
    keywords: {
      keywordAvatar: 'avatar',
      keywordAssistant: 'assistant',
      keywordEngine: 'engine'
    }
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
