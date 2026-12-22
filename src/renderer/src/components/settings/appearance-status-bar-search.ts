import type { StatusBarItem } from '../../../../shared/ui-chrome-types'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { catalogEntry, type LocalizedSearchEntry } from './settings-search-catalog'

export const getStatusBarToggles = createLocalizedCatalog(
  (): readonly ({
    id: StatusBarItem
    toggleDescription: string
  } & LocalizedSearchEntry)[] => [
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['9dc15020d7', 'Claude Usage'],
        description: ['de50c6f516', 'Show Claude token and cost usage in the status bar.'],
        keywords: {
          '896eb53fd4': 'status bar',
          c9fe3a7876: 'claude',
          '00a028f25f': 'usage',
          afbb6a3767: 'tokens',
          edbf0f63a0: 'cost',
          dea0a9a665: 'anthropic'
        }
      }),
      id: 'claude',
      toggleDescription: translate(
        'settings.appearance.statusBar.claudeToggleDescription',
        'Show Claude token and cost usage for the active workspace.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['54b1acf24f', 'Codex Usage'],
        description: ['e9e4412545', 'Show Codex token and cost usage in the status bar.'],
        keywords: {
          '896eb53fd4': 'status bar',
          '8dfd676c28': 'codex',
          '00a028f25f': 'usage',
          afbb6a3767: 'tokens',
          edbf0f63a0: 'cost',
          '97957e374e': 'openai'
        }
      }),
      id: 'codex',
      toggleDescription: translate(
        'settings.appearance.statusBar.codexToggleDescription',
        'Show Codex token and cost usage for the active workspace.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['5bfb874d05', 'Gemini Usage'],
        description: ['9660c5b2f1', 'Show Gemini token and cost usage in the status bar.'],
        keywords: {
          '896eb53fd4': 'status bar',
          '2804a920ad': 'gemini',
          '00a028f25f': 'usage',
          afbb6a3767: 'tokens',
          edbf0f63a0: 'cost',
          '51b0ccd6a2': 'google'
        }
      }),
      id: 'gemini',
      toggleDescription: translate(
        'settings.appearance.statusBar.geminiToggleDescription',
        'Show Gemini token and cost usage for the active workspace.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['antigravityUsageTitle', 'Antigravity Usage'],
        description: [
          'antigravityUsageDescription',
          'Show Antigravity subscription usage in the status bar.'
        ],
        keywords: {
          '896eb53fd4': 'status bar',
          antigravityKeyword: 'antigravity',
          '00a028f25f': 'usage',
          de586def95: 'subscription',
          '51b0ccd6a2': 'google'
        }
      }),
      id: 'antigravity',
      toggleDescription: translate(
        'settings.appearance.statusBar.antigravityToggleDescription',
        'Show Antigravity subscription usage for the active workspace.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['bc046e7899', 'OpenCode Go Usage'],
        description: ['7f72de7cbe', 'Show OpenCode Go token and cost usage in the status bar.'],
        keywords: {
          '896eb53fd4': 'status bar',
          a9d56852eb: 'opencode',
          d77537b580: 'opencode-go',
          '00a028f25f': 'usage',
          afbb6a3767: 'tokens',
          edbf0f63a0: 'cost'
        }
      }),
      id: 'opencode-go',
      toggleDescription: translate(
        'settings.appearance.statusBar.opencodeGoToggleDescription',
        'Show OpenCode Go token and cost usage for the active workspace.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['3a6c028ea8', 'Kimi Usage'],
        description: ['c927a155d5', 'Show Kimi subscription usage in the status bar.'],
        keywords: {
          '896eb53fd4': 'status bar',
          '40e5c3c285': 'kimi',
          '00a028f25f': 'usage',
          de586def95: 'subscription',
          '35565867cb': 'moonshot'
        }
      }),
      id: 'kimi',
      toggleDescription: translate(
        'settings.appearance.statusBar.kimiToggleDescription',
        'Show Kimi subscription usage for the active workspace.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['0f08f6b483', 'MiniMax Usage'],
        description: ['e46178eb1b', 'Show MiniMax subscription usage in the status bar.'],
        keywords: {
          '896eb53fd4': 'status bar',
          d16378a88f: 'minimax',
          '00a028f25f': 'usage',
          de586def95: 'subscription',
          d9e7cef86f: 'cookie',
          '25e51b62ee': 'rate limit'
        }
      }),
      id: 'minimax',
      toggleDescription: translate(
        'settings.appearance.statusBar.minimaxToggleDescription',
        'Show MiniMax subscription usage for the active workspace.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['f8e2a1c4b6', 'Grok Usage'],
        description: ['e7d1b0f3a5', 'Show Grok weekly credit usage from Grok CLI OAuth.'],
        keywords: {
          '896eb53fd4': 'status bar',
          d6c0a9e2f4: 'grok',
          c5b9f8d1e3: 'xai',
          '00a028f25f': 'usage',
          de586def95: 'subscription'
        }
      }),
      id: 'grok',
      toggleDescription: translate(
        'settings.appearance.statusBar.grokToggleDescription',
        'Show Grok subscription credit usage when signed in via Grok CLI.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['auto.components.settings.appearance.search.cursor.title', 'Cursor Usage'],
        description: [
          'auto.components.settings.appearance.search.cursor.description',
          'Show monthly Cursor plan usage from the Cursor sign-in on this computer.'
        ],
        keywords: {
          '896eb53fd4': 'status bar',
          'auto.components.settings.appearance.search.cursor.kw.cursor': 'cursor',
          '00a028f25f': 'usage',
          de586def95: 'subscription'
        }
      }),
      id: 'cursor',
      toggleDescription: translate(
        'settings.appearance.statusBar.cursorToggleDescription',
        'Show Cursor plan usage when signed in through cursor-agent or Cursor IDE.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['zcodeUsageTitle', 'ZCode Usage'],
        description: [
          'zcodeUsageDescription',
          'Show ZCode Coding Plan quota usage in the status bar.'
        ],
        keywords: {
          '896eb53fd4': 'status bar',
          zcode: 'zcode',
          '00a028f25f': 'usage',
          zai: 'zai',
          glm: 'glm'
        }
      }),
      id: 'zcode',
      toggleDescription: translate(
        'settings.appearance.statusBar.zcodeToggleDescription',
        'Show ZCode Coding Plan quota usage.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['57fb424c56', 'Remote Hosts'],
        description: ['f17d66d0d2', 'Show remote host connection status in the status bar.'],
        keywords: {
          '896eb53fd4': 'status bar',
          '6ecad74eb3': 'ssh',
          a278406ed5: 'remote',
          f4997e0f8a: 'connection',
          fe192b060e: 'host'
        }
      }),
      id: 'ssh',
      toggleDescription: translate(
        'settings.appearance.statusBar.sshToggleDescription',
        'Show configured SSH and remote Quirky hosts when any are available.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['7cf005b29f', 'Resource Manager'],
        description: [
          '81ef5abc2f',
          'Show CPU, memory, terminal sessions, and workspace disk usage in the status bar.'
        ],
        keywords: {
          '896eb53fd4': 'status bar',
          c690a15849: 'resource',
          '9c4d5f0894': 'manager',
          '4355f18ac6': 'memory',
          '4ddbde4999': 'cpu',
          '96b4fb0064': 'terminal',
          '90bdc043ea': 'disk',
          cb1cc62cf8: 'space'
        }
      }),
      id: 'resource-usage',
      toggleDescription: translate(
        'settings.appearance.statusBar.resourceUsageToggleDescription',
        'Show the Resource Manager. Click it for CPU, memory, sessions, daemon controls, and workspace disk scans.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.search.', {
        title: ['cf409b6c4d', 'Ports'],
        description: ['0ececfa190', 'Show live workspace ports in the status bar.'],
        keywords: {
          '896eb53fd4': 'status bar',
          '006e67b279': 'ports',
          '46d21eef62': 'localhost',
          '43cfba3b95': 'server',
          dc02c8759d: 'workspace'
        }
      }),
      id: 'ports',
      toggleDescription: translate(
        'settings.appearance.statusBar.portsToggleDescription',
        'Show live workspace ports. Click it for workspace-scoped ports and external listeners.'
      )
    },
    {
      ...catalogEntry('auto.components.settings.appearance.status.bar.search.', {
        title: ['editor.gitBlame.statusTitle', 'Git blame'],
        description: [
          'editor.gitBlame.statusDescription',
          'Show who last changed the cursor line in the status bar.'
        ],
        keywords: {
          f4fc00a1ec: 'git',
          ba09037722: 'blame',
          '4c512761cc': 'author',
          '41abe93485': 'commit'
        }
      }),
      id: 'git-blame',
      toggleDescription: translate(
        'editor.gitBlame.statusDescription',
        'Show who last changed the cursor line in the status bar.'
      )
    }
  ]
)
