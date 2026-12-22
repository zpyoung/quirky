import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getEphemeralVmsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.ephemeralVms.search.', {
    title: ['cloudVmTitle', 'Cloud VM'],
    description: [
      'description',
      'Learn how repo-owned recipes give each workspace its own on-demand, disposable environment.'
    ],
    keywords: {
      'auto.components.settings.experimental.search.0d24759f14': 'experimental',
      keywordVm: 'vm',
      keywordSandbox: 'sandbox',
      keywordCloud: 'cloud',
      keywordRecipe: 'recipe',
      keywordEphemeral: 'ephemeral'
    },
    targetSectionId: 'ephemeral-vms'
  })
)
