import type { Repo } from '../../../../shared/repo-types'
import type { SettingsSearchEntry } from './settings-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from './settings-search-keywords'

export const REPOSITORY_ISSUES_SETTING_TITLE = 'Issues'

export function getRepositoryIssuesSearchEntries(repo: Repo): SettingsSearchEntry[] {
  return [
    {
      title: translate('settings.repository.issues.title', 'Issues'),
      description: translate(
        'settings.repository.issues.description',
        'The ID prefix for this project’s issues, and how many days a Backlog issue can sit untouched before it returns to Triage.'
      ),
      keywords: [
        repo.displayName,
        ...translateSearchKeyword('settings.repository.issues.keyword.issues', 'issues'),
        ...translateSearchKeyword('settings.repository.issues.keyword.prefix', 'prefix'),
        ...translateSearchKeyword('settings.repository.issues.keyword.stale', 'stale'),
        ...translateSearchKeyword('settings.repository.issues.keyword.triage', 'triage')
      ]
    }
  ]
}
