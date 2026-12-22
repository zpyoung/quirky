import type { Repo } from '../../../../shared/repo-types'
import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'

export function getRepositoryGitHooksSearchEntries(repo: Repo): SettingsSearchEntry[] {
  return [
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['b79df26937', 'Setup Script'],
      description: [
        'baaf70bb37',
        'Local and shared scripts that run after a new worktree is created.'
      ],
      keywords: {
        '8655e3387b': 'hooks',
        '5590388dfa': 'setup',
        a31b43a7f8: 'setup script',
        '491b05d6e6': 'setup command',
        '6b80f7d3c8': 'local settings scripts',
        '9cad92fe77': 'quirky.yaml hooks',
        bf460fded8: 'yaml'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['bce0ca23c6', 'Archive Script'],
      description: [
        'acd1157f0c',
        'Local and shared scripts that run before a worktree is archived.'
      ],
      keywords: {
        '8655e3387b': 'hooks',
        '4c17787d7b': 'archive',
        fbfd2386e8: 'archive script',
        a1a4c51d58: 'archive command',
        '6b80f7d3c8': 'local settings scripts',
        '9cad92fe77': 'quirky.yaml hooks',
        bf460fded8: 'yaml'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['cc11699c3d', 'Advanced'],
      description: ['d141897c90', 'Command source and quirky.yaml details.'],
      keywords: {
        '19f58d6d89': 'advanced',
        ed269fad69: 'command source',
        '0432d2fb7c': 'local',
        '603c68b68c': 'quirky.yaml',
        fcb8fa8144: 'shared',
        '1d90a6cfbb': 'both',
        f1e1bfa89f: 'source',
        '5e9445bbfd': 'authoritative'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['cdfe398068', 'When to Run Setup'],
      description: ['c00a549e03', 'Choose the default behavior when a setup script is available.'],
      keywords: {
        f9d84b7971: 'setup run policy',
        waitForSetupBeforeAgent: 'wait for setup before starting agent',
        '80c490b012': 'ask',
        a69c5cbe90: 'run by default',
        c5e8bdbcbb: 'skip by default'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['d86ea12d16', 'Custom GitHub Issue Command'],
      description: [
        'd42d1e49c0',
        'File-based linked-issue command configured via quirky.yaml and optional local override.'
      ],
      keywords: {
        '2011a6a4f2': 'github issue command',
        '66b584bd6c': 'issue command',
        ec70364df2: 'workflow',
        '9dc60d7f6d': 'github',
        '603c68b68c': 'quirky.yaml',
        bc7e504b8e: '.quirky/issue-command'
      },
      extraKeywords: [repo.displayName]
    })
  ]
}
