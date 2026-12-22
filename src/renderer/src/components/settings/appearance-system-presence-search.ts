import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getRendererAppPlatform } from '@/lib/renderer-app-platform'
import { isWebClientLocation } from '@/lib/web-client-location'
import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'

const getSystemTrayEntryCatalog = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['9a115966d3', 'Minimize to Tray on Close'],
    description: [
      '4d5b9427b5',
      'When enabled, closing the window keeps Quirky running in the system tray instead of quitting.'
    ],
    keywords: {
      e5bc35d59e: 'window'
    },
    extraKeywords: ['tray', 'system tray', 'minimize', 'close', 'notification area', 'background']
  })
])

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
  showSystemTray?: boolean
}

export function getSystemTrayEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showSystemTray ??
    // Why: a Windows web client can report win32, but it has no local tray.
    (getRendererAppPlatform() === 'win32' && !isWebClientLocation())
  return show ? getSystemTrayEntryCatalog() : []
}

export function getMenuBarIconEntries(
  options: SystemPresenceSearchOptions = {}
): SettingsSearchEntry[] {
  const show =
    options.showMenuBarIcon ?? (getRendererAppPlatform() === 'darwin' && !isWebClientLocation())
  return show ? getMenuBarIconEntryCatalog() : []
}
