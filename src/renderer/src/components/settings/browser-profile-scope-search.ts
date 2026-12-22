import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getBrowserProfileScopeSearchEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.browser.search.', {
    title: ['settings.browser.profileScope.title', 'Profile for new tabs'],
    description: [
      'settings.browser.profileScope.description',
      'Share one Default profile everywhere, or give each repo or workspace its own cookies and storage, so local dev servers stop sharing logins.'
    ],
    keywords: {
      '2d2d995c58': 'browser',
      '7539f6336c': 'profile',
      '29193a51d5': 'cookies',
      '8f036ea11f': 'worktree',
      'settings.browser.profileScope.keywordRepo': 'repo',
      'settings.browser.profileScope.keywordIsolate': 'isolate',
      '82ba1c80ea': 'localhost'
    }
  })
)
