import { getAgentCatalog } from '@/lib/agent-catalog'
import {
  getAgentAwakeDescription,
  getAgentAwakeSearchKeywords,
  getAgentAwakeTitle
} from './agent-awake-copy'
import {
  getAgentGeneratedTabTitlesDescription,
  getAgentGeneratedTabTitlesSearchKeywords,
  getAgentGeneratedTabTitlesTitle
} from './agent-generated-tab-title-copy'
import {
  getAgentStatusHooksDescription,
  getAgentStatusHooksSearchKeywords,
  getAgentStatusHooksTitle
} from './agent-status-hooks-copy'
import {
  getAgentWorkspaceTrustDescription,
  getAgentWorkspaceTrustSearchKeywords,
  getAgentWorkspaceTrustTitle
} from './agent-workspace-trust-copy'
import { getAgentApprovalsCopy } from './agent-approvals-copy'
import { getAgentCacheTimerSearchEntries } from './agent-cache-timer-search'
import {
  getCodexTerminalServerIsolationDescription,
  getCodexTerminalServerIsolationSearchKeywords,
  getCodexTerminalServerIsolationTitle
} from './codex-terminal-server-isolation-copy'
import { translate } from '@/i18n/i18n'
import { searchKeywords, uniqueKeywords } from './settings-search-keywords'
import { catalogEntry } from './settings-search-catalog'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

function buildAgentSettingsKeywords(): string[] {
  const keywords = searchKeywords([
    { key: 'auto.components.settings.agents.search.96ba2373b6', fallback: 'agent' },
    { key: 'auto.components.settings.agents.search.d8f3a8b8a0', fallback: 'default' },
    { key: 'auto.components.settings.agents.search.167daeb5e9', fallback: 'command' },
    { key: 'auto.components.settings.agents.search.be59907510', fallback: 'override' },
    { key: 'auto.components.settings.agents.search.a6d594c17d', fallback: 'install' },
    { key: 'auto.components.settings.agents.search.f2932bf22b', fallback: 'detected' },
    { key: 'auto.components.settings.agents.search.2afd3b5858', fallback: 'enable' },
    { key: 'auto.components.settings.agents.search.60393e1b17', fallback: 'disable' },
    { key: 'auto.components.settings.agents.search.2e188c771c', fallback: 'hide' },
    { key: 'auto.components.settings.agents.search.87fffe6c20', fallback: 'show' },
    { key: 'auto.components.settings.agents.search.permission', fallback: 'permission' },
    { key: 'auto.components.settings.agents.search.permissions', fallback: 'permissions' },
    { key: 'auto.components.settings.agents.search.yolo', fallback: 'yolo', englishOnly: true },
    { key: 'auto.components.settings.agents.search.manual', fallback: 'manual' },
    { key: 'settings.agents.autoPermissions', fallback: 'Auto' },
    { key: 'settings.agents.approveForMe', fallback: 'approve for me' },
    {
      key: 'auto.components.settings.agents.search.e2b7c0dcd7',
      fallback: 'github',
      englishOnly: true
    }
  ])

  for (const agent of getAgentCatalog()) {
    keywords.push(...expandAgentSearchText(agent.id), ...expandAgentSearchText(agent.label))
    keywords.push(...expandAgentSearchText(agent.cmd))
  }

  return uniqueKeywords(keywords)
}

function expandAgentSearchText(value: string): string[] {
  const spaced = value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()

  return spaced === value ? [value] : [value, spaced]
}

type AgentsPaneSearchOptions = {
  includeAgentAwake?: boolean
  includeAgentRuntime?: boolean
  includeAgentWorkspaceTrust?: boolean
  includeCodexTerminalServerIsolation?: boolean
}

const AGENT_AWAKE_SEARCH_ENTRY_ID = 'agent-awake'
const AGENT_WORKSPACE_TRUST_SEARCH_ENTRY_ID = 'agent-workspace-trust'
const AGENT_RUNTIME_SEARCH_ENTRY_ID = 'agent-runtime'
const CODEX_TERMINAL_SERVER_ISOLATION_SEARCH_ENTRY_ID = 'codex-terminal-server-isolation'

const getAllAgentsPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.agents.search.bb9ad95777', 'Agents'),
    description: translate(
      'auto.components.settings.agents.search.01926b9d8c',
      'Configure AI coding agents, default agent, and command overrides.'
    ),
    keywords: buildAgentSettingsKeywords()
  },
  catalogEntry('auto.components.settings.agents.search.', {
    title: ['agentRuntime', 'Agent Runtime'],
    id: AGENT_RUNTIME_SEARCH_ENTRY_ID,
    description: [
      'agentRuntimeDescription',
      'Choose whether agents are detected and launched on Windows or in WSL by default.'
    ],
    keywords: {
      '96ba2373b6': 'agent',
      runtime: 'runtime',
      d2952dfd74: 'location',
      agentLocation: 'agent location',
      '77c02fa3c3': 'windows',
      d608654c03: 'wsl',
      f622b8eb2a: 'linux',
      '839e82c81f': 'detect',
      '2814401339': 'installed',
      installedAgentsWsl: 'installed agents in wsl',
      '719f53350c': 'path'
    }
  }),
  {
    title: getAgentStatusHooksTitle(),
    description: getAgentStatusHooksDescription(),
    keywords: getAgentStatusHooksSearchKeywords()
  },
  {
    title: getAgentWorkspaceTrustTitle(),
    id: AGENT_WORKSPACE_TRUST_SEARCH_ENTRY_ID,
    description: getAgentWorkspaceTrustDescription(),
    keywords: getAgentWorkspaceTrustSearchKeywords()
  },
  {
    title: getCodexTerminalServerIsolationTitle(),
    id: CODEX_TERMINAL_SERVER_ISOLATION_SEARCH_ENTRY_ID,
    description: getCodexTerminalServerIsolationDescription(),
    keywords: getCodexTerminalServerIsolationSearchKeywords()
  },
  catalogEntry('auto.components.settings.agents.search.', {
    title: ['settings.agents.codexHistorySharing.title', 'Share Codex history across accounts'],
    id: 'codex-history-sharing',
    description: [
      'settings.agents.codexHistorySharing.description',
      'Makes conversations resumable from other Codex accounts on this host. Turning it off leaves existing history in place.'
    ],
    keywords: {
      '34e611f758': 'Codex',
      b083fbe17d: 'history',
      d680ba89f0: 'share',
      b161a022a5: 'accounts'
    }
  }),
  {
    title: getAgentGeneratedTabTitlesTitle(),
    description: getAgentGeneratedTabTitlesDescription(),
    keywords: getAgentGeneratedTabTitlesSearchKeywords()
  },
  {
    title: getAgentAwakeTitle(),
    id: AGENT_AWAKE_SEARCH_ENTRY_ID,
    description: getAgentAwakeDescription(),
    keywords: getAgentAwakeSearchKeywords()
  },
  catalogEntry('auto.components.settings.agents.search.', {
    title: ['agentPermissions', 'Agent Permissions'],
    description: [
      'settings.agents.permissionsSearchDescription',
      'Launch agents with Manual, Auto, or Yolo permissions.'
    ],
    keywords: {
      permission: 'permission',
      permissions: 'permissions',
      yolo: 'yolo',
      manual: 'manual',
      'settings.agents.autoPermissions': 'Auto',
      skip: 'skip',
      checks: 'checks'
    }
  }),
  getAgentApprovalsCopy().section,
  ...getAgentApprovalsCopy().rows,
  ...getAgentCacheTimerSearchEntries()
])

export function getAgentsPaneSearchEntries({
  includeAgentAwake = true,
  includeAgentRuntime = true,
  includeAgentWorkspaceTrust = true,
  includeCodexTerminalServerIsolation = true
}: AgentsPaneSearchOptions = {}) {
  const hiddenIds = new Set<string>()
  if (!includeAgentAwake) {
    hiddenIds.add(AGENT_AWAKE_SEARCH_ENTRY_ID)
  }
  if (!includeAgentRuntime) {
    hiddenIds.add(AGENT_RUNTIME_SEARCH_ENTRY_ID)
  }
  if (!includeAgentWorkspaceTrust) {
    hiddenIds.add(AGENT_WORKSPACE_TRUST_SEARCH_ENTRY_ID)
  }
  if (!includeCodexTerminalServerIsolation) {
    hiddenIds.add(CODEX_TERMINAL_SERVER_ISOLATION_SEARCH_ENTRY_ID)
  }
  return getAllAgentsPaneSearchEntries().filter((entry) => !entry.id || !hiddenIds.has(entry.id))
}
