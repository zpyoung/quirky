import { catalog } from '../settings-search-catalog'

export const getMcpServersPaneSearchEntries = catalog('components.settings.mcpServers.', [
  {
    title: ['searchTitle', 'MCP Servers'],
    description: [
      'searchDescription',
      'Choose which agents and workspaces get the MCP servers on this host.'
    ],
    keywords: {
      keywordMcp: 'mcp',
      keywordServer: 'server',
      keywordTools: 'tools',
      keywordModelContext: 'model context protocol'
    }
  }
])
