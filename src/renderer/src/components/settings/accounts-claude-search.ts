import { catalog } from './settings-search-catalog'

export const getAccountsClaudeSearchEntries = catalog('auto.components.settings.accounts.search.', [
  {
    title: ['75682e1b62', 'Claude Accounts'],
    description: [
      'dd75a73991',
      'Optional account switching for Claude while preserving shared chat context.'
    ],
    keywords: {
      e14049e1a8: 'claude',
      '06662af91e': 'account',
      '5b3f18ef4a': 'switch',
      '8b06729e0f': 'active',
      '86edc96bc9': 'status bar',
      c759741d77: 'quota',
      f2d666a886: 'optional'
    }
  },
  {
    title: [
      'accounts.claude.switchSessions.settingTitle',
      'When you switch accounts while Claude is running'
    ],
    description: [
      'accounts.claude.switchSessions.settingDescription',
      'Restarting continues each running conversation on the new account.'
    ],
    keywords: {
      e14049e1a8: 'claude',
      '5b3f18ef4a': 'switch',
      'accounts.claude.switchSessions.keyword.restart': 'restart',
      'accounts.claude.switchSessions.keyword.running': 'running'
    }
  }
])
