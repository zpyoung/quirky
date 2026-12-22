import type { SettingsSearchEntry } from './settings-search'
import { catalog } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getAccountsClaudeSearchEntries } from './accounts-claude-search'

export const getAccountsLocationSearchEntries = catalog(
  'auto.components.settings.accounts.search.',
  [
    {
      title: ['d09fb5ca92', 'Account Location'],
      description: [
        'b84a5b0c8a',
        'Choose whether provider accounts are inspected and added on this device or in WSL.'
      ],
      keywords: {
        '06662af91e': 'account',
        '593720c17f': 'location',
        bdbd1e668e: 'windows',
        '0b4d948eb5': 'wsl',
        '488a7e9206': 'linux',
        '9f70aa706c': 'provider',
        e02c136ad0: 'auth'
      }
    }
  ]
)

export const getAccountsCodexSearchEntries = catalog('auto.components.settings.accounts.search.', [
  {
    title: ['17c5d244eb', 'Codex Accounts'],
    description: [
      'b40d5b6570',
      'Optional account switching for Codex and live rate limit fetching.'
    ],
    keywords: {
      '70d1b8def5': 'codex',
      '06662af91e': 'account',
      e949b08ffb: 'rate limit',
      '86edc96bc9': 'status bar',
      c759741d77: 'quota',
      f2d666a886: 'optional',
      '77e32a2ad3': 'reauthenticate',
      '02c438bc7b': 'expired',
      '042885c07c': 'out of date'
    }
  },
  {
    title: ['a4bcfd6f86', 'Active Codex Account'],
    description: [
      '87a4a8584e',
      'Choose which optional saved Codex account powers live quota reads.'
    ],
    keywords: {
      '70d1b8def5': 'codex',
      '06662af91e': 'account',
      '5b3f18ef4a': 'switch',
      '8b06729e0f': 'active',
      '86edc96bc9': 'status bar',
      f2d666a886: 'optional',
      '35b461d817': 'sign in'
    }
  },
  {
    title: ['auto.components.settings.CodexHistoryDiskUsage.title', 'Codex history size'],
    targetSectionId: 'accounts-codex',
    keywords: {
      '813af62f3b': 'disk usage',
      '8676087cd5': 'storage'
    }
  }
])

export const getAccountsGeminiSearchEntries = catalog('auto.components.settings.accounts.search.', [
  {
    title: ['d819755b02', 'Use Gemini CLI credentials'],
    description: [
      'bada4a3218',
      'Extracts OAuth credentials from your local Gemini CLI installation to authenticate with Google.'
    ],
    keywords: {
      e8e1ff3887: 'gemini',
      '8630464352': 'cli',
      '933deaf732': 'oauth',
      '7118d2f908': 'credentials',
      b7c2cee442: 'experimental',
      e949b08ffb: 'rate limit',
      '86edc96bc9': 'status bar'
    }
  }
])

export const getAccountsOpencodeSearchEntries = catalog(
  'auto.components.settings.accounts.search.',
  [
    {
      title: ['6ed1401020', 'OpenCode Go Session Cookie'],
      description: [
        '25591bf95b',
        'Paste the full opencode.ai Cookie header, including __Host-console_session, for rate limit fetching.'
      ],
      keywords: {
        '8dcbef1856': 'opencode',
        '61f7d1fcbe': 'cookie',
        '9c4e40cf6b': 'session',
        '37020a02c2': 'console',
        e949b08ffb: 'rate limit',
        '86edc96bc9': 'status bar'
      }
    },
    {
      title: ['4ee2029e9c', 'OpenCode Go Workspace ID'],
      description: ['38d22ff8d6', 'Optional workspace ID override if the automatic lookup fails.'],
      keywords: {
        '8dcbef1856': 'opencode',
        be8b621bdc: 'workspace',
        '421c6be25e': 'id',
        '7e67d7d1b6': 'wrk',
        e949b08ffb: 'rate limit',
        '86edc96bc9': 'status bar'
      }
    }
  ]
)

export const getAccountsMiniMaxSearchEntries = catalog(
  'auto.components.settings.accounts.search.',
  [
    {
      title: ['733f9e2a93', 'MiniMax Usage'],
      description: [
        'f8374c3151',
        'Configure MiniMax usage tracking. Pick the overseas or China endpoint, then paste a session cookie or save an API key that works on either host.'
      ],
      keywords: {
        d16378a88f: 'minimax',
        '61f7d1fcbe': 'cookie',
        '9c4e40cf6b': 'session',
        b2c4e7f1a8: 'endpoint',
        '3a9b6d2c4e': 'api key',
        '5d8f1a3b7c': 'china',
        '7e2a4b8c1d': 'overseas',
        e949b08ffb: 'rate limit',
        '86edc96bc9': 'status bar'
      }
    }
  ]
)

export const getAccountsGrokSearchEntries = catalog('auto.components.settings.accounts.search.', [
  {
    title: ['f4a8c2e1b7', 'Grok (xAI) Usage'],
    description: ['e3b7d1f9a2', 'OAuth sign-in via Grok CLI (grok login) for weekly credit usage.'],
    keywords: {
      d2c6a0e8f1: 'grok',
      c1b5f9d7e0: 'xai',
      b0a4e8c6d9: 'oauth',
      a9f3d7b5c8: 'login',
      e949b08ffb: 'rate limit',
      '86edc96bc9': 'status bar'
    }
  }
])

export const getAccountsAntigravitySearchEntries = catalog('accounts.antigravity.keyword.', [
  {
    title: ['accounts.antigravity.searchTitle', 'Antigravity Accounts'],
    description: [
      'accounts.antigravity.searchDescription',
      'Save and select native agy Google accounts on the execution host.'
    ],
    keywords: {
      antigravity: 'antigravity',
      agy: 'agy',
      google: 'google',
      accounts: 'accounts',
      'auto.components.settings.accounts.search.a9f3d7b5c8': 'login',
      'auto.components.settings.accounts.search.cursor.kw.usage': 'usage'
    }
  }
])

export const getAccountsCursorSearchEntries = catalog(
  'auto.components.settings.accounts.search.cursor.kw.',
  [
    {
      title: ['auto.components.settings.accounts.search.cursor.title', 'Cursor Usage'],
      description: [
        'auto.components.settings.accounts.search.cursor.description',
        'Monthly plan usage read from the Cursor sign-in already on this computer (cursor-agent login).'
      ],
      keywords: {
        cursor: 'cursor',
        usage: 'usage',
        spend: 'spend',
        rateLimit: 'rate limit',
        statusBar: 'status bar'
      }
    }
  ]
)

export const getAccountsZcodePlanSearchEntries = catalog(
  'auto.components.settings.accounts.search.zcodePlan.kw.',
  [
    {
      title: ['auto.components.settings.accounts.search.zcodePlan.title', 'GLM Coding Plan'],
      description: [
        'auto.components.settings.accounts.search.zcodePlan.description',
        'Track Z.AI or Zhipu (BigModel) GLM Coding Plan usage. Pick the site and save the plan API key.'
      ],
      keywords: {
        glm: 'glm',
        zai: 'zai',
        zhipu: 'zhipu',
        bigmodel: 'bigmodel',
        codingPlan: 'coding plan',
        rateLimit: 'rate limit'
      }
    }
  ]
)

export const getAccountsPaneSearchEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  ...getAccountsClaudeSearchEntries(),
  ...getAccountsCodexSearchEntries(),
  ...getAccountsGeminiSearchEntries(),
  ...getAccountsOpencodeSearchEntries(),
  ...getAccountsMiniMaxSearchEntries(),
  ...getAccountsGrokSearchEntries(),
  ...getAccountsAntigravitySearchEntries(),
  ...getAccountsCursorSearchEntries(),
  ...getAccountsZcodePlanSearchEntries()
])
