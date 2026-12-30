import type { RepositoryHomepage } from '../../../src/shared/repository-homepages'

export type RepositoryPreview =
  | 'projects'
  | 'chooser'
  | 'providers'
  | 'other'
  | 'offline'
  | 'error'
  | 'narrow'

const githubOrigin = {
  remoteName: 'origin',
  provider: 'github',
  url: 'https://github.com/zach/beacon'
} satisfies RepositoryHomepage
const gitlabOrigin = {
  remoteName: 'origin',
  provider: 'gitlab',
  url: 'https://gitlab.com/team/atlas'
} satisfies RepositoryHomepage

export const repositoryHomepages = {
  projects: { atlas: [gitlabOrigin], beacon: [githubOrigin] },
  chooser: {
    atlas: [],
    beacon: [
      { remoteName: 'mirror', provider: 'github', url: 'https://github.com/ops/beacon' },
      { remoteName: 'release', provider: 'gitlab', url: 'https://gitlab.com/team/beacon' }
    ]
  },
  providers: {
    atlas: [
      { remoteName: 'origin', provider: 'azure', url: 'https://dev.azure.com/team/Apps/_git/atlas' }
    ],
    beacon: [
      { remoteName: 'origin', provider: 'bitbucket', url: 'https://bitbucket.org/team/beacon' }
    ]
  },
  other: {
    atlas: [
      { remoteName: 'origin', provider: 'other', url: 'https://code.example.org/team/atlas' }
    ],
    beacon: [
      { remoteName: 'origin', provider: 'codeberg', url: 'https://codeberg.org/team/beacon' }
    ]
  },
  offline: { atlas: [gitlabOrigin], beacon: [githubOrigin] },
  error: { atlas: [gitlabOrigin], beacon: [githubOrigin] },
  narrow: { atlas: [gitlabOrigin], beacon: [githubOrigin] }
} satisfies Record<RepositoryPreview, { atlas: RepositoryHomepage[]; beacon: RepositoryHomepage[] }>
