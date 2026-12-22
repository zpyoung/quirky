import type { SettingsSearchEntry } from './settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { catalogEntry } from './settings-search-catalog'

export const getAdvancedNetworkSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('auto.components.settings.general.search.', {
    title: ['auto.components.settings.AdvancedNetworkSettingsSection.c46cdbbd4e', 'Network'],
    description: [
      'auto.components.settings.AdvancedNetworkSettingsSection.823e0f15b1',
      'Proxy URL for Quirky network requests and local terminal children.'
    ],
    keywords: {
      '20b711ac9e': 'proxy',
      '8f03d44672': 'http_proxy',
      b9096a44cf: 'https_proxy',
      '91a46caafc': 'no_proxy',
      '3a73054565': 'bypass',
      '3566fce83f': 'localhost',
      c56cb6f1c2: 'network',
      nodeDistMirror: 'mirror',
      nodeDistNodejs: 'nodejs'
    }
  })
])
