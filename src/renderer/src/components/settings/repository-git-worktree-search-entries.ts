import type { Repo } from '../../../../shared/repo-types'
import type { SettingsSearchEntry } from './settings-search'
import { catalogEntry } from './settings-search-catalog'

export function getRepositoryGitWorktreeSearchEntries(repo: Repo): SettingsSearchEntry[] {
  return [
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['externalWorktrees', 'External worktrees'],
      description: [
        'externalWorktreesDescription',
        'Override whether worktrees created outside Quirky appear for this project.'
      ],
      keywords: {
        external: 'external',
        visibility: 'visibility',
        sidebar: 'sidebar'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['094adbe930', 'Default Worktree Base'],
      description: ['f571081ec4', 'Default base branch or ref when creating worktrees.'],
      keywords: {
        f41cef5083: 'base ref',
        '9811f3d152': 'branch'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['443d127b5a', 'Worktree Location'],
      description: ['cd33a5525e', 'Project-specific directory for new worktrees.'],
      keywords: {
        f3e6dee5fe: 'worktree path',
        a325a89dff: 'workspace path',
        '1ff4f12c0c': 'directory',
        '58d8bca414': 'relative',
        '4733ec2395': '../worktrees'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['1f0f20bbb6', 'Sparse Checkout Presets'],
      description: ['90a331fd68', 'Saved directory sets for sparse worktree creation.'],
      keywords: {
        '4f3c0230c2': 'sparse',
        aa42616e3d: 'checkout',
        '095fca94fe': 'preset',
        '9f5ae26ccd': 'presets',
        '1ff4f12c0c': 'directory',
        '4e2529722c': 'directories',
        '4b9a18a56d': 'monorepo'
      },
      extraKeywords: [repo.displayName]
    }),
    catalogEntry('auto.components.settings.repository.search.', {
      title: ['01b3377ebc', 'Worktree Shared Paths'],
      description: [
        'ed885e589f',
        'Paths to materialize from the primary checkout into newly created worktrees.'
      ],
      keywords: {
        apfs: 'apfs',
        clone: 'clone',
        copy: 'copy',
        c06adcf136: 'symlink',
        '7e228fc439': 'symlinks',
        f1c53f2820: 'worktree',
        '3c180a251c': 'link',
        fcb8fa8144: 'shared',
        '0a3a582794': 'env',
        '84da7fa2d7': 'node_modules'
      },
      extraKeywords: [repo.displayName]
    })
  ]
}
