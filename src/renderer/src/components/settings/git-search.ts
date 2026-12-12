import { getAutoRenameBranchSearchEntries } from './auto-rename-branch-search'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from './settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export function gitDiffLegacyEncodingSearchEntry() {
  return {
    title: translate('sourceControl.diff.legacyEncoding.title', 'Git diff fallback encoding'),
    description: translate(
      'sourceControl.diff.legacyEncoding.description',
      'Preview non-UTF-8 files using the selected encoding. UTF-8 files are unchanged; legacy previews are read-only.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'sourceControl.diff.legacyEncoding.legacyEncodingKeyword',
        'legacy encoding'
      ),
      ...translateSearchKeyword('sourceControl.diff.legacyEncoding.gbk', 'GBK', {
        englishOnly: true
      }),
      ...translateSearchKeyword('sourceControl.diff.legacyEncoding.big5', 'Big5', {
        englishOnly: true
      }),
      ...translateSearchKeyword('sourceControl.diff.legacyEncoding.shiftJis', 'Shift JIS', {
        englishOnly: true
      }),
      ...translateSearchKeyword('sourceControl.diff.legacyEncoding.nonUtf8Keyword', 'non UTF-8')
    ]
  }
}

export const getGitPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.git.search.68bd65fdb8', 'Branch Prefix'),
    description: translate(
      'auto.components.settings.git.search.5ecd91c5ef',
      'Prefix added to branch names when creating worktrees.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.git.search.f83c8937c4', 'branch naming'),
      ...translateSearchKeyword('auto.components.settings.git.search.1d2fae1fa2', 'git username'),
      ...translateSearchKeyword('auto.components.settings.git.search.769ddd7f81', 'custom')
    ]
  },
  {
    title: translate(
      'auto.components.settings.git.search.jiraIssueKeyCasingTitle',
      'Jira Key Casing'
    ),
    description: translate(
      'auto.components.settings.git.search.jiraIssueKeyCasingDescription',
      'Casing of the Jira issue key in the workspace and branch names Quirky suggests for new Jira-linked workspaces, such as PROJ-123-fix-login instead of proj-123-fix-login. Existing workspaces and names you type are never changed.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.git.search.jira', 'jira'),
      ...translateSearchKeyword('auto.components.settings.git.search.issueKey', 'issue key'),
      ...translateSearchKeyword('auto.components.settings.git.search.f83c8937c4', 'branch naming'),
      ...translateSearchKeyword('auto.components.settings.git.search.uppercase', 'uppercase'),
      ...translateSearchKeyword('auto.components.settings.git.search.lowercase', 'lowercase')
    ]
  },
  {
    title: translate(
      'auto.components.settings.git.search.f8bda25f29',
      'Keep Local Main Up to Date'
    ),
    description: translate(
      'auto.components.settings.git.search.0e993bf00f',
      'When you create a workspace, Quirky refreshes the remote base and safely fast-forwards your matching local branch, such as main or master. This keeps commands like git diff main...HEAD from comparing against stale history. Quirky skips the update if that branch has uncommitted changes or local-only commits.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.git.search.e3e9adde59', 'main'),
      ...translateSearchKeyword('auto.components.settings.git.search.28192e3a63', 'master'),
      ...translateSearchKeyword('auto.components.settings.git.search.564942ffc5', 'origin/main'),
      ...translateSearchKeyword('auto.components.settings.git.search.6ee3cfff02', 'git diff'),
      ...translateSearchKeyword('auto.components.settings.git.search.c41e345153', 'behind main'),
      ...translateSearchKeyword('auto.components.settings.git.search.0849b571fe', 'up to date'),
      ...translateSearchKeyword('auto.components.settings.git.search.d9f70d51a0', 'stale main'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.ab0e22c9f6',
        'refresh local main'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.de06e9d105', 'base ref'),
      ...translateSearchKeyword('auto.components.settings.git.search.bae91effdd', 'fresh base'),
      ...translateSearchKeyword('auto.components.settings.git.search.0c75583ca9', 'safely'),
      ...translateSearchKeyword('auto.components.settings.git.search.035134fcd9', 'worktree')
    ]
  },
  {
    title: translate(
      'auto.components.settings.git.search.sourceControlGroupOrderTitle',
      'Source Control Group Order'
    ),
    description: translate(
      'auto.components.settings.git.search.sourceControlGroupOrderDescription',
      'Choose whether Staged Changes or Changes appear first in Source Control.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.git.search.groupOrder', 'group order'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.changesFirst',
        'changes first'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.stagedFirst', 'staged first'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.untrackedFirst',
        'untracked first'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.sourceControl',
        'source control'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.gitChanges', 'git changes')
    ]
  },
  {
    title: translate(
      'auto.components.settings.git.search.compareAgainstUpstreamTitle',
      'Default Compare Base'
    ),
    description: translate(
      'auto.components.settings.git.search.compareAgainstUpstreamDescription',
      "Choose which base Source Control uses by default for committed-change comparisons. Branch upstream follows the current branch automatically and falls back to the repository default branch when no upstream exists. You can still change the compare base per worktree from that worktree's Git panel. Pull Request and rebase targets don't change."
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.git.search.compareBase', 'compare base'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.defaultCompareBase',
        'default compare base'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.defaultBranch',
        'default branch'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.repositoryDefault',
        'repository default'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.branchUpstream',
        'branch upstream'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.currentBranch',
        'current branch'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.upstream', 'upstream'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.localChanges',
        'local changes'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.originMaster',
        'origin/master'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.committedChanges',
        'committed changes'
      ),
      ...translateSearchKeyword('auto.components.settings.git.search.diffBase', 'diff base'),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.sourceControl',
        'source control'
      )
    ]
  },
  gitDiffLegacyEncodingSearchEntry(),
  {
    title: translate(
      'auto.components.settings.git.search.pullRequestRefreshCadenceTitle',
      'Pull request refresh cadence'
    ),
    description: translate(
      'auto.components.settings.git.search.pullRequestRefreshCadenceDescription',
      'Set the minimum time between automatic review and checks updates. Manual refresh is unchanged.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.git.search.pullRequestRefreshPoll',
        'poll'
      ),
      ...translateSearchKeyword(
        'auto.components.settings.git.search.pullRequestRefreshInterval',
        'refresh interval'
      )
    ]
  },
  ...getAutoRenameBranchSearchEntries()
])
