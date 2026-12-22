import { catalog } from './settings-search-catalog'

export const getIntegrationsPaneSearchEntries = catalog(
  'auto.components.settings.integrations.search.',
  [
    {
      title: ['f16e41cc72', 'GitHub Integration'],
      description: ['7166b9090c', 'GitHub authentication via the gh CLI.'],
      keywords: {
        b79c21bd42: 'github',
        '41ccade05c': 'gh',
        c450244ad7: 'integration'
      }
    },
    {
      title: ['b50b71ef9d', 'GitLab Integration'],
      description: ['6e2ab619c6', 'GitLab authentication via the glab CLI.'],
      keywords: {
        b939695c69: 'gitlab',
        b40cbe5de4: 'glab',
        c450244ad7: 'integration',
        '581844769a': 'mr',
        '371ee914d2': 'merge request'
      }
    },
    {
      title: ['617603509b', 'Jira Integration'],
      description: ['76f6af7c57', 'Connect Jira Cloud or update Jira API token credentials.'],
      keywords: {
        e1263dd748: 'jira',
        '7345b7c3e6': 'atlassian',
        c450244ad7: 'integration',
        '2ec2bd328c': 'api token',
        '20540996ef': 'credentials',
        '3c3d3d8ffa': 'connect',
        a626990bd2: 'disconnect'
      }
    },
    {
      title: ['b027b4b318', 'Linear Integration'],
      description: ['16a486a49d', 'Connect Linear to browse and link issues.'],
      keywords: {
        '7319e3015b': 'linear',
        c450244ad7: 'integration',
        faa0b5a0d9: 'api key',
        '3c3d3d8ffa': 'connect',
        a626990bd2: 'disconnect'
      }
    }
  ]
)
