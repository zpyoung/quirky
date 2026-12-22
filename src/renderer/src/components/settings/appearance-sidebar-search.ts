import type { SettingsSearchEntry } from './settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { catalogEntry } from './settings-search-catalog'

export const getLeftSidebarAppearanceEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.appearance.search.leftSidebarAppearance.', {
    title: ['title', 'Left Sidebar Appearance'],
    description: [
      'settings.appearance.appTheme.sidebarTintDescription',
      'Use the app theme or add a tint to the left sidebar.'
    ],
    keywords: {
      'auto.components.settings.appearance.search.5bff6a2ef0': 'sidebar',
      project: 'project',
      background: 'background',
      tint: 'tint'
    }
  })
)

export const getWorkspaceCardLayoutEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.appearance.search.workspaceCardLayout.', {
    title: ['title', 'Workspace Card Layout'],
    description: ['description', 'Workspace cards can use compact or detailed layouts.'],
    keywords: {
      compact: 'compact',
      compactDisplay: 'compact display',
      workspaceCards: 'workspace cards',
      worktreeCards: 'worktree cards',
      'auto.components.settings.appearance.search.5bff6a2ef0': 'sidebar',
      cardLayout: 'card layout',
      workspaceOptions: 'workspace options',
      detailed: 'detailed'
    }
  })
)

export const getShowPinnedWorktreesInGroupsEntry = createLocalizedCatalog((): SettingsSearchEntry =>
  catalogEntry('auto.components.settings.appearance.search.showPinnedWorktreesInGroups.', {
    title: ['title', 'Also show pinned worktrees in their original lists'],
    description: [
      'description',
      'Pinned worktrees stay in Pinned and also appear in All, Project, Status, and PR.'
    ],
    keywords: {
      pinned: 'pinned',
      worktree: 'worktree',
      workspace: 'workspace',
      'auto.components.settings.appearance.search.5bff6a2ef0': 'sidebar',
      all: 'all',
      project: 'project',
      status: 'status',
      pr: 'pr',
      duplicate: 'duplicate'
    }
  })
)

export const getSidebarEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['155a1e7438', 'Show Tasks Button'],
    description: ['9a248333c7', 'Show the Tasks button at the top of the left sidebar.'],
    keywords: {
      '0d5a74b606': 'tasks',
      '5bff6a2ef0': 'sidebar',
      '6cf5f54ce1': 'button',
      '648eeada79': 'hide',
      ac79fe4a04: 'show',
      '2ee4810f38': 'github',
      '6b846424cc': 'linear'
    }
  }),
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['caa27e1a8e', 'Show Automations Button'],
    description: ['ae13a0d340', 'Show the Automations button at the top of the left sidebar.'],
    keywords: {
      b186f3cefb: 'automations',
      '58f4e22fa2': 'automation',
      '4c920ab2d1': 'schedule',
      '5bff6a2ef0': 'sidebar',
      '6cf5f54ce1': 'button',
      '648eeada79': 'hide',
      ac79fe4a04: 'show'
    }
  }),
  catalogEntry('auto.components.settings.appearance.search.', {
    title: ['1de96ec8a6', 'Show Quirky Mobile Button'],
    description: ['682293cadf', 'Show the Quirky Mobile button at the top of the left sidebar.'],
    keywords: {
      '74618577c7': 'mobile',
      '5e5b8878bf': 'phone',
      '5bff6a2ef0': 'sidebar',
      '6cf5f54ce1': 'button',
      '648eeada79': 'hide',
      ac79fe4a04: 'show',
      '839fb1e3ed': 'toolbox'
    }
  }),
  getLeftSidebarAppearanceEntry(),
  getShowPinnedWorktreesInGroupsEntry()
])
