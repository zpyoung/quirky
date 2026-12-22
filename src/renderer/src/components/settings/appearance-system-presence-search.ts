import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRendererAppPlatform } from '@/lib/renderer-app-platform'
import { isWebClientLocation } from '@/lib/web-client-location'
import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'

const getMenuBarIconEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('settings.appearance.menuBarIcon.', {
    title: ['title', 'Show Menu Bar Icon'],
    description: [
      'description',
      'Keep an Quirky shortcut and activity indicator in the macOS menu bar.'
    ],
    keywords: {
      'auto.components.settings.appearance.search.1f2880a9d5': 'quirky'
    },
    extraKeywords: ['menu bar', 'tray', 'status item', 'activity', 'background']
  })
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
