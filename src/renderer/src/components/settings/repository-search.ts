import type { Repo } from '../../../../shared/repo-types'
import { isFolderRepo } from '../../../../shared/repo-kind'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host'
import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'
import { getRepositoryFormatterSearchEntry } from './RepositoryFormatterSection'
import { getRepositoryGitAuthorSearchEntries } from './repository-git-author-search-entries'
import { getRepositoryGitHooksSearchEntries } from './repository-git-hooks-search-entries'
import { getRepositoryGitWorktreeSearchEntries } from './repository-git-worktree-search-entries'
import { getRepositoryWorkspaceCleanupSearchEntry } from './repository-workspace-cleanup-search'

type RepositoryPaneSearchOptions = {
  pluginSettings?: SettingsSearchEntry[]
  isLocalWindowsProject?: boolean
  windowsRuntimeSupported?: boolean
}

export function getRepositoryPaneSearchEntries(
  repo: Repo,
  options: RepositoryPaneSearchOptions = {}
): SettingsSearchEntry[] {
  const isFolder = isFolderRepo(repo)
  const isLocalWindowsProject =
    options.isLocalWindowsProject ??
    (Boolean(options.windowsRuntimeSupported) &&
      getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID)
  return [
    getRepositoryFormatterSearchEntry(),
    catalogEntry('components.RepositoryJiraProjectSection.', {
      title: ['title', 'Default Jira project'],
      description: [
        'description',
        'Default the Jira issue picker and Tasks list to this project. You can change it for each worktree.'
      ],
      keywords: {
        keywordJira: 'jira',
        keywordDefaultProject: 'default project',
        keywordIssuePicker: 'issue picker'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['7e1e456a95', 'Display Name'],
      description: ['883aad2801', 'Project-specific display details for the sidebar and tabs.'],
      keywords: {
        '92af66c7ce': 'project name',
        cd73b976d7: 'repository name'
      },
      extraKeywords: [repo.displayName, repo.path]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['b24f00294a', 'Project Icon'],
      description: ['a1f3a2bd47', 'Project icon and color used in the sidebar and tabs.'],
      keywords: {
        '6438a94c63': 'project icon',
        b2546efab5: 'repository icon',
        '8d045419b1': 'color',
        '6d8de2f090': 'hex',
        c1075178cf: 'badge',
        cb4b4de666: 'avatar',
        '9dc60d7f6d': 'github',
        '1e73e840ff': 'emoji',
        '27733eb6c1': 'favicon'
      },
      extraKeywords: [repo.displayName]
    }),
    ...(!isFolder
      ? [
          catalogEntry('auto.components.settings.repository.search.', {
            title: ['githubAccount', 'GitHub Account'],
            description: [
              'githubAccountDescription',
              'Bind a keyring gh login for this project’s GitHub API calls.'
            ],
            keywords: {
              '9dc60d7f6d': 'github',
              githubAccountKeyword: 'github account',
              ghAccount: 'gh account',
              login: 'login',
              token: 'token'
            },
            extraKeywords: [repo.displayName]
          })
        ]
      : []),
    ...(repo.upstream && !isFolder
      ? [
          catalogEntry('auto.components.settings.repository.search.', {
            title: ['keepForkUpToDate', 'Keep Fork Up to Date'],
            description: [
              'keepForkUpToDateDescription',
              'Safely fast-forward this fork from upstream.'
            ],
            keywords: {
              fork: 'fork',
              upstream: 'upstream',
              syncFork: 'sync fork',
              fastForward: 'fast-forward',
              behindUpstream: 'behind upstream',
              origin: 'origin',
              defaultBranch: 'default branch'
            },
            extraKeywords: [repo.displayName, repo.upstream.owner, repo.upstream.repo]
          })
        ]
      : []),
    ...(isFolder || !isLocalWindowsProject
      ? []
      : [
          catalogEntry('auto.components.settings.repository.search.', {
            title: ['projectRuntime', 'Project Runtime'],
            description: [
              'projectRuntimeDescription',
              'Choose whether this project runs on Windows or WSL.'
            ],
            keywords: {
              runtime: 'runtime',
              execution: 'execution',
              windowsHost: 'windows host',
              wsl: 'wsl',
              distro: 'distro',
              agentRuntime: 'agent runtime',
              skillRuntime: 'skill runtime'
            },
            extraKeywords: [repo.displayName]
          })
        ]),
    ...(isFolder ? [] : getRepositoryGitWorktreeSearchEntries(repo)),
    ...(isFolder ? [] : [getRepositoryWorkspaceCleanupSearchEntry(repo)]),
    ...(isFolder ? [] : (options.pluginSettings ?? [])),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['c5266c2c9d', 'Remove Project'],
      description: ['c86478c3d8', 'Remove this project from Quirky.'],
      keywords: {
        '3067595d82': 'delete',
        '6469de5368': 'project',
        cc876ca5f2: 'repository'
      },
      extraKeywords: [repo.displayName]
    }),
    ...(isFolder
      ? []
      : [...getRepositoryGitAuthorSearchEntries(repo), ...getRepositoryGitHooksSearchEntries(repo)])
  ]
}
