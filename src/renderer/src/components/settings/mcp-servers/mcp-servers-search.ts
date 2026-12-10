import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../settings-search-keywords'

export const getMcpServersPaneSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('components.settings.mcpServers.searchTitle', 'MCP Servers'),
    description: translate(
      'components.settings.mcpServers.searchDescription',
      'MCP servers this host gives the Claude Code and Codex terminals it starts.'
    ),
    keywords: [
      ...translateSearchKeyword('components.settings.mcpServers.keywordMcp', 'mcp'),
      ...translateSearchKeyword('components.settings.mcpServers.keywordServer', 'server'),
      ...translateSearchKeyword('components.settings.mcpServers.keywordTools', 'tools'),
      ...translateSearchKeyword(
        'components.settings.mcpServers.keywordModelContext',
        'model context protocol'
      )
    ]
  }
])
