import type { Repo } from '../../../../shared/repo-types'
import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'

export function getRepositoryWorkspaceCleanupSearchEntry(repo: Repo): SettingsSearchEntry {
  return catalogEntry('components.settings.repository.workspaceCleanup.', {
    title: ['rules', 'Cleanup rules'],
    description: ['rulesDescription', 'Which workspace cleanup rules apply to this project.'],
    keywords: {
      keywordCleanup: 'cleanup',
      keywordDelete: 'delete',
      keywordMerged: 'merged'
    },
    extraKeywords: [repo.displayName]
  })
}
