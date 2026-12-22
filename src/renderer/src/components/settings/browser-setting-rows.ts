import { translate } from '@/i18n/i18n'
import { getBrowserProfileScopeSearchEntry } from './browser-profile-scope-search'
import { catalogEntry } from './settings-search-catalog'
import { segmentedRow, switchRow } from './settings-row-schema'

export const BrowserLocalhostWorktreeLabelsRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.BrowserLocalhostWorktreeLabelsSetting.', {
      title: ['8ac8c3ad19', 'Localhost Worktree Labels'],
      description: [
        '1db3c8b983',
        'Open workspace ports as worktree-specific Quirky localhost URLs so browser tabs are easier to tell apart.'
      ],
      extraKeywords: ['browser', 'localhost', 'ports', 'worktree', 'tabs', 'favicon', 'labels']
    }),
  read: (settings) => settings.localhostWorktreeLabelsEnabled === true,
  write: (localhostWorktreeLabelsEnabled) => ({ localhostWorktreeLabelsEnabled })
})

export const BrowserProfileScopeRow = segmentedRow<'shared' | 'repo' | 'worktree'>({
  copy: getBrowserProfileScopeSearchEntry,
  read: (settings) => settings.browserProfileScope ?? 'shared',
  write: (browserProfileScope) => ({ browserProfileScope }),
  id: 'browser-profile-scope',
  size: 'sm',
  options: () => [
    {
      value: 'shared',
      label: translate('settings.browser.profileScope.optionShared', 'Shared'),
      tooltip: translate(
        'settings.browser.profileScope.optionSharedTooltip',
        'New tabs use the Default profile (or the one picked under Session & Cookies).'
      )
    },
    {
      value: 'repo',
      label: translate('settings.browser.profileScope.optionRepo', 'Per repo'),
      tooltip: translate(
        'settings.browser.profileScope.optionRepoTooltip',
        "Each repo's workspaces share one profile, created on first use."
      )
    },
    {
      value: 'worktree',
      label: translate('settings.browser.profileScope.optionWorktree', 'Per workspace'),
      tooltip: translate(
        'settings.browser.profileScope.optionWorktreeTooltip',
        'Each workspace gets its own profile, deleted with the workspace.'
      )
    }
  ]
})
