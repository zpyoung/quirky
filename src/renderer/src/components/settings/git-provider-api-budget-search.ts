import { catalog } from './settings-search-catalog'

export const getGitProviderApiBudgetSearchEntries = catalog(
  'auto.components.settings.git.search.',
  [
    {
      title: ['ff86e354c4', 'GitHub API Budget'],
      description: ['1139f61512', 'Current GitHub CLI REST, Search, and GraphQL rate limits.'],
      keywords: {
        d088806071: 'github',
        '16f53f7323': 'gh',
        '65b69d9f80': 'graphql',
        b7e52124c7: 'rate limit',
        '40f9b815fd': 'api budget'
      }
    },
    {
      title: ['83ecb3f470', 'GitLab API Budget'],
      description: ['2b4a72885d', 'Current GitLab CLI REST rate-limit headers when available.'],
      keywords: {
        '4808f065b3': 'gitlab',
        ead733645f: 'glab',
        b7e52124c7: 'rate limit',
        '40f9b815fd': 'api budget'
      }
    }
  ]
)
