import { z } from 'zod'
import {
  MCP_AGENT_CONFIG_WORKSPACE_ENV,
  type McpHostList,
  type McpServer
} from '../../shared/mcp-servers/mcp-servers'
import type { CommandHandler } from '../dispatch'
import { getOptionalStringFlag, getRequiredStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'
import { runMcpConnect } from '../mcp/mcp-connect'

const fileScope = z.tuple([
  z.string(),
  z.string().min(1).max(4096).nullable(),
  z.string().regex(/^[a-f0-9]{64}$/)
])

function readFileScope(
  agent: string
): { workspaceId: string | null; workspaceSeal: string } | null {
  try {
    const scope = fileScope.safeParse(
      JSON.parse(process.env[MCP_AGENT_CONFIG_WORKSPACE_ENV] ?? 'null')
    )
    return scope.success && scope.data[0] === agent
      ? { workspaceId: scope.data[1], workspaceSeal: scope.data[2] }
      : null
  } catch {
    return null
  }
}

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
    const agent = getRequiredStringFlag(flags, 'agent')
    const proof = getOptionalStringFlag(flags, 'agent-file')
    const scope = proof ? readFileScope(agent) : null
    await runMcpConnect(client, {
      id: getRequiredStringFlag(flags, 'id'),
      agent,
      workspaceId: proof ? (scope?.workspaceId ?? null) : outside ? null : (workspace ?? null),
      ...(proof ? { agentFile: scope ? { proof, workspaceSeal: scope.workspaceSeal } : null } : {}),
      cwd
    })
  }
}
