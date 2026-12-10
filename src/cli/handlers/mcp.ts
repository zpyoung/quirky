import type { McpHostList, McpServer } from '../../shared/mcp-servers/mcp-servers'
import type { CommandHandler } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'
import { runMcpConnect } from '../mcp/mcp-connect'

function formatServer(server: McpServer): string {
  const off = server.agentsOff.length > 0 ? `  (off for ${server.agentsOff.join(', ')})` : ''
  const workspaces =
    server.workspaces.later && server.workspaces.off.length === 0
      ? 'all workspaces'
      : server.workspaces.later
        ? `all but ${server.workspaces.off.length} workspace(s)`
        : `${server.workspaces.on.length} workspace(s)`
  return `${server.name}\t${server.transport}\t${server.detail}\t${workspaces}${off}`
}

export const MCP_HANDLERS: Record<string, CommandHandler> = {
  'mcp list': async ({ client, json }) => {
    try {
      const result = await client.call<McpHostList>('mcpServers.list')
      printResult(result, json, ({ servers }) =>
        servers.length > 0 ? servers.map(formatServer).join('\n') : 'No MCP servers on this host.'
      )
    } catch (error) {
      if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'This Quirky host has no MCP server list yet. Update Quirky on that host.'
        )
      }
      throw error
    }
  },
  'mcp connect': async ({ client, flags, cwd }) => {
    const outside = flags.get('outside-workspace') === true
    const workspace = getOptionalStringFlag(flags, 'workspace')
    await runMcpConnect(client, {
      id: getRequiredStringFlag(flags, 'id'),
      agent: getRequiredStringFlag(flags, 'agent'),
      workspaceId: outside ? null : (workspace ?? null),
      cwd
    })
  }
}
