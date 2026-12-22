import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getBrowserMemorySaverSearchEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('settings.browser.memorySaver.searchKeywords.', {
    title: ['settings.browser.memorySaver.title', 'Memory Saver'],
    description: [
      'settings.browser.memorySaver.description',
      "Frees memory from tabs you haven't viewed. They reload when you open them."
    ],
    keywords: {
      'auto.components.settings.browser.search.2d2d995c58': 'browser',
      memory: 'memory',
      tabs: 'tabs',
      idle: 'idle',
      sleep: 'sleep',
      performance: 'performance'
    }
  })
)
