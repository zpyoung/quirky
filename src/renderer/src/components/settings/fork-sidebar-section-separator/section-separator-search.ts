import type { SettingsSearchEntry } from '../settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { catalogEntry } from '../settings-search-catalog'

export const getSidebarSectionSeparatorEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('fork.sidebarSectionSeparator.', {
    title: ['title', 'Sidebar section separators'],
    description: ['description', 'Show divider lines between top-level projects and groups.'],
    keywords: {
      keywordSidebar: 'sidebar',
      keywordSeparator: 'separator',
      keywordDivider: 'divider',
      keywordProject: 'project',
      keywordGroup: 'group'
    }
  })
)
