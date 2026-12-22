import { getAutoRenameBranchSearchEntries } from './auto-rename-branch-search'
import { translate } from '@/i18n/i18n'
import { catalog } from './settings-search-catalog'

export function gitDiffLegacyEncodingSearchEntry() {
  return {
    title: translate('sourceControl.diff.legacyEncoding.title', 'Git diff fallback encoding'),
    description: translate(
      'sourceControl.diff.legacyEncoding.description',
      'Preview non-UTF-8 files using the selected encoding. UTF-8 files are unchanged; legacy previews are read-only.'
    ),
    keywords: ['legacy encoding', 'GBK', 'Big5', 'Shift JIS', 'non UTF-8']
  }
}

export const getGitPaneSearchEntries = catalog('auto.components.settings.git.search.', [
  {
    title: ['68bd65fdb8', 'Branch Prefix'],
    description: ['5ecd91c5ef', 'Prefix added to branch names when creating worktrees.'],
    keywords: {
      f83c8937c4: 'branch naming',
      '1d2fae1fa2': 'git username',
      '769ddd7f81': 'custom'
    }
  },
  {
    title: ['jiraIssueKeyCasingTitle', 'Jira Key Casing'],
    description: [
      'jiraIssueKeyCasingDescription',
      'Casing of the Jira issue key in the workspace and branch names Quirky suggests for new Jira-linked workspaces, such as PROJ-123-fix-login instead of proj-123-fix-login. Existing workspaces and names you type are never changed.'
    ],
    keywords: {
      jira: 'jira',
      issueKey: 'issue key',
      f83c8937c4: 'branch naming',
      uppercase: 'uppercase',
      lowercase: 'lowercase'
    }
  },
  {
    title: ['f8bda25f29', 'Keep Local Main Up to Date'],
    description: [
      '0e993bf00f',
      'When you create a workspace, Quirky refreshes the remote base and safely fast-forwards your matching local branch, such as main or master. This keeps commands like git diff main...HEAD from comparing against stale history. Quirky skips the update if that branch has uncommitted changes or local-only commits.'
    ],
    keywords: {
      e3e9adde59: 'main',
      '28192e3a63': 'master',
      '564942ffc5': 'origin/main',
      '6ee3cfff02': 'git diff',
      c41e345153: 'behind main',
      '0849b571fe': 'up to date',
      d9f70d51a0: 'stale main',
      ab0e22c9f6: 'refresh local main',
      de06e9d105: 'base ref',
      bae91effdd: 'fresh base',
      '0c75583ca9': 'safely',
      '035134fcd9': 'worktree'
    }
  },
  {
    title: ['sourceControlGroupOrderTitle', 'Source Control Group Order'],
    description: [
      'sourceControlGroupOrderDescription',
      'Choose whether Staged Changes or Changes appear first in Source Control.'
    ],
    keywords: {
      groupOrder: 'group order',
      changesFirst: 'changes first',
      stagedFirst: 'staged first',
      untrackedFirst: 'untracked first',
      sourceControl: 'source control',
      gitChanges: 'git changes'
    }
  },
  {
    title: ['compareAgainstUpstreamTitle', 'Default Compare Base'],
    description: [
      'compareAgainstUpstreamDescription',
      "Choose which base Source Control uses by default for committed-change comparisons. Branch upstream follows the current branch automatically and falls back to the repository default branch when no upstream exists. You can still change the compare base per worktree from that worktree's Git panel. Pull Request and rebase targets don't change."
    ],
    keywords: {
      compareBase: 'compare base',
      defaultCompareBase: 'default compare base',
      defaultBranch: 'default branch',
      repositoryDefault: 'repository default',
      branchUpstream: 'branch upstream',
      currentBranch: 'current branch',
      upstream: 'upstream',
      localChanges: 'local changes',
      originMaster: 'origin/master',
      committedChanges: 'committed changes',
      diffBase: 'diff base',
      sourceControl: 'source control'
    }
  },
  gitDiffLegacyEncodingSearchEntry,
  () => ({
    title: 'Pull request refresh cadence',
    description:
      'Set the minimum time between automatic review and checks updates. Manual refresh is unchanged.',
    keywords: ['poll', 'refresh interval']
  }),
  getAutoRenameBranchSearchEntries
])
