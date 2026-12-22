import type { SettingsSearchEntry } from './settings-search'
import { getAdvancedNetworkSearchEntries } from './advanced-network-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { catalogEntry } from './settings-search-catalog'

export const getAdvancedPaneSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  ...getAdvancedNetworkSearchEntries(),
  catalogEntry('auto.components.settings.advanced.search.', {
    title: ['11eea3da72', 'HTTP/1.1 Compatibility'],
    description: [
      '585f56fae0',
      'Use HTTP/1.1 for Electron networking when HTTP/2 fails behind a proxy.'
    ],
    keywords: {
      e04e9db503: 'advanced',
      '2b4d26d11e': 'networking',
      '4d44352eea': 'network',
      '48a1c8f534': 'http',
      '4b4ae4345a': 'http2',
      a0f71bd909: 'http/2',
      f8ff125ebe: 'http1',
      '621233008b': 'http/1.1',
      '65bf6af262': 'compatibility',
      f98a60af11: 'proxy',
      '4383251647': 'vpn',
      '79e0947e95': 'support',
      '6576fce4d2': 'troubleshooting',
      e61ed8ab33: 'updates',
      a7002e1ac4: 'updater'
    }
  }),
  catalogEntry('settings.uninstall.keywords.', {
    title: ['settings.uninstall.title', 'Uninstall Quirky'],
    description: [
      'settings.uninstall.searchDescription',
      'Remove agent hooks, the quirky command, the quirky serve server and hooks on SSH hosts.'
    ],
    keywords: {
      uninstall: 'uninstall',
      remove: 'remove',
      delete: 'delete',
      cleanup: 'cleanup',
      hooks: 'hooks'
    }
  })
])

function findEntry(title: string): SettingsSearchEntry {
  const entry = getAdvancedPaneSearchEntries().find((e) => e.title === title)
  if (!entry) {
    throw new Error(`Missing advanced-pane search entry: "${title}"`)
  }
  return entry
}

export function getAdvancedSearchEntry() {
  return {
    http1Compatibility: findEntry(
      translate('auto.components.settings.advanced.search.11eea3da72', 'HTTP/1.1 Compatibility')
    ),
    uninstall: findEntry(translate('settings.uninstall.title', 'Uninstall Quirky'))
  } as const
}
