import type { Repo } from '../../../../shared/repo-types'
import type { SettingsSearchEntry } from './settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from './settings-search-keywords'

export function getRepositoryWorkspaceCleanupSearchEntry(repo: Repo): SettingsSearchEntry {
  return {
    title: translate('components.settings.repository.workspaceCleanup.rules', 'Cleanup rules'),
    description: translate(
      'components.settings.repository.workspaceCleanup.rulesDescription',
      'Which workspace cleanup rules apply to this project.'
    ),
    keywords: [
      repo.displayName,
      ...translateSearchKeyword(
        'components.settings.repository.workspaceCleanup.keywordCleanup',
        'cleanup'
      ),
      ...translateSearchKeyword(
        'components.settings.repository.workspaceCleanup.keywordDelete',
        'delete'
      ),
      ...translateSearchKeyword(
        'components.settings.repository.workspaceCleanup.keywordMerged',
        'merged'
      )
    ]
  }
}
