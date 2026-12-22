import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getBrowserUserAgentSearchEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.browser.search.userAgent.', {
    title: ['settings.browser.userAgent.title', 'Browser identity'],
    description: [
      'settings.browser.userAgent.description',
      'Choose the user agent for every browser profile and page. Changes take effect after a restart.'
    ],
    keywords: {
      'auto.components.settings.browser.search.2d2d995c58': 'browser',
      identity: 'identity',
      userAgent: 'user agent',
      native: 'native',
      cleaned: 'cleaned',
      restart: 'restart'
    }
  })
)
