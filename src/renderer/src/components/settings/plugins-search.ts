import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import type { SettingsSearchEntry } from './settings-search'

export const getPluginsPaneSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('auto.components.settings.plugins.search.title', 'Plugins'),
    description: translate(
      'auto.components.settings.plugins.search.description',
      'Install and manage experimental Quirky plugins.'
    ),
    keywords: [
      translate('auto.components.settings.plugins.search.install', 'install plugin'),
      translate('auto.components.settings.plugins.search.permissions', 'plugin permissions'),
      translate('auto.components.settings.plugins.search.logs', 'plugin logs'),
      translate('auto.components.settings.plugins.search.development', 'development plugins')
    ]
  },
  {
    title: translate('auto.components.settings.plugins.search.chatViews', 'Chat views'),
    description: translate(
      'auto.components.settings.plugins.search.chatViewsDescription',
      'Choose which view draws each agent’s chat tabs.'
    ),
    keywords: [translate('auto.components.settings.plugins.search.chatView', 'chat view')]
  }
])

export function getPluginsSectionPresentation() {
  return {
    title: translate('auto.components.settings.PluginsSettingsSection.title', 'Plugins'),
    badge: translate(
      'auto.components.settings.PluginsSettingsSection.experimental',
      'Experimental'
    ),
    description: translate(
      'auto.components.settings.PluginsSettingsSection.description',
      'Install and manage Quirky plugins. Plugins run on this computer, even for SSH workspaces.'
    ),
    searchEntries: getPluginsPaneSearchEntries()
  }
}
