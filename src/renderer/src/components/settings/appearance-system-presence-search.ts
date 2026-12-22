import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRendererAppPlatform } from '@/lib/renderer-app-platform'
import { isWebClientLocation } from '@/lib/web-client-location'
import type { SettingsSearchEntry } from './settings-search'
import { translateSearchKeyword } from './settings-search-keywords'

const getMenuBarIconEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('settings.appearance.menuBarIcon.title', 'Show Menu Bar Icon'),
    description: translate(
      'settings.appearance.menuBarIcon.description',
      'Keep an Quirky shortcut and activity indicator in the macOS menu bar.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.appearance.menuBarIcon.keyword.menuBar', 'menu bar', {
        englishOnly: true
      }),
      ...translateSearchKeyword('auto.components.settings.appearance.search.tray.tray', 'tray', {
        englishOnly: true
      }),
      ...translateSearchKeyword('auto.components.settings.appearance.search.1f2880a9d5', 'quirky'),
      ...translateSearchKeyword(
        'settings.appearance.menuBarIcon.keyword.statusItem',
        'status item',
        { englishOnly: true }
      ),
      ...translateSearchKeyword('settings.appearance.menuBarIcon.keyword.activity', 'activity', {
        englishOnly: true
      }),
      ...translateSearchKeyword(
        'auto.components.settings.appearance.search.tray.background',
        'background',
        { englishOnly: true }
      )
    ]
  }
])

type SystemPresenceSearchOptions = {
  showMenuBarIcon?: boolean
}

export function getMenuBarIconEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showMenuBarIcon ?? (getRendererAppPlatform() === 'darwin' && !isWebClientLocation())
  return show ? getMenuBarIconEntryCatalog() : []
}
