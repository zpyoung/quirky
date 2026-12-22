import { catalog } from './settings-search-catalog'

export const getCommitMessageAiPaneSearchEntries = catalog(
  'auto.components.settings.commit.message.ai.search.',
  [
    {
      title: ['24dbdfca78', 'Show Source Control AI actions'],
      description: [
        '0b946b2abe',
        'Adds action recipes for Source Control commit, pull request, branch-name, and fix actions.'
      ],
      keywords: {
        c33cb1b982: 'ai',
        '127d512e75': 'commit',
        '93e5210da8': 'message',
        '8e9cc598d7': 'generate',
        '3766941527': 'agent',
        f121bec167: 'claude',
        '542e1a00a7': 'codex',
        '82109d627d': 'source control',
        ee14a9e9f7: 'enabled'
      }
    },
    {
      title: ['3c4e5e5938', 'Action recipes'],
      description: [
        '18b6d38835',
        'Agent, CLI arguments, and command template used by each Source Control AI button.'
      ],
      keywords: {
        '3766941527': 'agent',
        '0f29331fed': 'arguments',
        '61117e57f3': 'args',
        '57c851a68c': 'cli',
        f4731b22bf: 'command',
        '8e0bcc5d99': 'model',
        b7d50da4d8: 'template',
        '402f101af8': 'prompt',
        '37c65bbb44': 'fix',
        c46e665f7e: 'checks',
        '53e8504fb2': 'ci',
        d22a6459e4: 'conflicts',
        '127d512e75': 'commit',
        '110be48b81': 'pull request',
        d32936bb2a: 'branch'
      }
    },
    {
      title: ['eefd33788c', 'PR creation defaults'],
      description: ['001ca3f2af', 'Defaults used when the Create PR composer opens.'],
      keywords: {
        '110be48b81': 'pull request',
        b261c88609: 'pr',
        '7e264b926b': 'draft',
        b7d50da4d8: 'template',
        '8e9cc598d7': 'generate',
        '181cdb0637': 'open'
      }
    }
  ]
)
