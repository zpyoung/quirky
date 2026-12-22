import type { SettingsSearchEntry } from './settings-search'
import { catalog, catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getAutoRenameBranchParentSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry =>
    catalogEntry('auto.components.settings.auto.rename.branch.search.', {
      title: ['427f2cd1eb', 'Auto-rename branch & worktree'],
      description: [
        'ea94b9da8a',
        'Rename the auto-generated branch based on the work once an agent starts.'
      ],
      keywords: {
        '9319bd9827': 'branch',
        '55a1860e47': 'rename',
        '7803423877': 'auto',
        f0acf64301: 'creature name',
        '3ef3cbe98c': 'agent',
        '40d21f2efc': 'prompt',
        '10485c4fc5': 'command',
        '7adefcdd94': 'template',
        ed677944cc: 'worktree',
        a482f6a423: 'slug',
        f41833025e: 'generate'
      }
    })
)

export const getAutoRenameBranchAdvancedSearchEntries = catalog(
  'auto.components.settings.auto.rename.branch.search.',
  [
    {
      title: ['722551c5b3', 'Branch name command template'],
      description: ['672387fb77', 'Agent command template used when generating branch names.'],
      keywords: {
        '40d21f2efc': 'prompt',
        '502aa57681': 'instructions',
        '50139297e6': 'built-in prompt',
        '10485c4fc5': 'command',
        '7adefcdd94': 'template',
        a482f6a423: 'slug',
        '0971762141': 'kebab-case'
      }
    }
  ]
)

export const getAutoRenameBranchSearchEntries = createLocalizedCatalog(
  (): SettingsSearchEntry[] => [
    getAutoRenameBranchParentSearchEntry(),
    ...getAutoRenameBranchAdvancedSearchEntries()
  ]
)
