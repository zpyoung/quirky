// mcpServers.*: the host's own MCP server list, for any of the user's clients. Every write tells
// the other clients to re-read.
import {
  McpServerAdd,
  McpServerConnect,
  McpServerCopy,
  McpServerPreviewPaste,
  McpServerSetAgentEnabled,
  McpServerSetWorkspaces,
  McpServerTarget,
  McpServerUpdate
} from '../../../../shared/rpc-contract/mcp-servers-params'
import {
  mcpServerWorkspaceKeyOf,
  type McpServer,
  type McpServerConnection
} from '../../../../shared/mcp-servers/mcp-servers'
import { McpServersError } from '../../../../shared/mcp-servers/mcp-servers-error'
import { McpServerConfigSchema } from '../../../../shared/mcp-servers/mcp-server-config'
import { parseMcpServersPaste } from '../../../../shared/mcp-servers/mcp-server-paste'
import {
  addMcpServers,
  mcpHostListTargets,
  mcpServerDetails,
  openMcpServerForLaunch,
  readMcpHostList,
  removeMcpServer,
  setMcpServerAgentEnabled,
  setMcpServerWorkspaces,
  updateMcpServer
} from '../../../mcp-servers/mcp-host-list'
import { mcpHostListEpoch } from '../../../mcp-servers/mcp-host-list-file'
import {
  discoveredMcpServers,
  readAgentMcpServers
} from '../../../mcp-servers/agent-mcp-config-read'
import { defineMethod, type RpcContext } from '../core'

/**
 * Runs `work`; when the list was written since the call began, tells every client to re-read,
 * even when the work failed after writing.
 */
async function onHost<T>(context: RpcContext, work: () => Promise<T>): Promise<T> {
  const epoch = mcpHostListEpoch()
  try {
    return await work()
  } finally {
    if (mcpHostListEpoch() !== epoch) {
      context.runtime.notifyMcpServersChanged()
    }
  }
}

const changed = (server: McpServer) => ({ server })

function pasted(source: string) {
  try {
    return parseMcpServersPaste(source)
  } catch (error) {
    throw new McpServersError(
      'mcp_server_invalid',
      error instanceof Error ? error.message : String(error)
    )
  }
}

/** The answer carries saved values, so only this host's own CLI (beside its agents) is served. */
function assertLocalCaller(context: RpcContext): void {
  if (
    context.pairedDeviceId !== undefined ||
    context.clientKind === 'mobile' ||
    (context.caller !== undefined && context.caller.kind !== 'local-cli')
  ) {
    throw new McpServersError(
      'mcp_server_not_for_caller',
      'Only agents on this host connect to its MCP servers.'
    )
  }
}

export const MCP_SERVER_METHODS = [
  defineMethod({
    name: 'mcpServers.list',
    permission: 'workspace',
    params: null,
    handler: (_params, context) => onHost(context, () => readMcpHostList())
  }),
  defineMethod({
    // What a paste would add, without adding it, so the Add dialog can name the servers first.
    name: 'mcpServers.previewPaste',
    permission: 'workspace',
    params: McpServerPreviewPaste,
    handler: async (params) => ({
      servers: pasted(params.source).map((server) => ({
        name: server.name,
        transport: 'url' in server ? ('http' as const) : ('command' as const),
        detail: 'url' in server ? server.url : [server.command, ...server.args].join(' '),
        secretNames: Object.keys(('url' in server ? server.headers : server.env) ?? {})
      }))
    })
  }),
  defineMethod({
    name: 'mcpServers.add',
    permission: 'settings-write',
    params: McpServerAdd,
    handler: (params, context) =>
      onHost(context, async () => {
        if ('config' in params) {
          const { config } = params
          const given = McpServerConfigSchema.parse(
            'url' in config
              ? {
                  name: config.name,
                  url: config.url,
                  headers: Object.fromEntries(config.headers.map((row) => [row.key, row.value]))
                }
              : {
                  name: config.name,
                  command: config.command,
                  args: config.args,
                  env: Object.fromEntries(config.env.map((row) => [row.key, row.value]))
                }
          )
          const servers = await addMcpServers([given], {
            nameGiven: true,
            workspaces: params.workspaces
          })
          return { ...changed(servers[0]!), servers }
        }
        const given = pasted(params.source)
        const renamed =
          params.name !== undefined && given.length === 1
            ? [{ ...given[0]!, name: params.name }]
            : given
        const servers = await addMcpServers(renamed, {
          nameGiven: renamed !== given,
          workspaces: params.workspaces
        })
        return { ...changed(servers[0]!), servers }
      })
  }),
  defineMethod({
    name: 'mcpServers.details',
    permission: 'settings-write',
    params: McpServerTarget,
    handler: (params, context) => onHost(context, () => mcpServerDetails(params.id))
  }),
  defineMethod({
    name: 'mcpServers.update',
    permission: 'settings-write',
    params: McpServerUpdate,
    handler: (params, context) =>
      onHost(context, async () =>
        changed(await updateMcpServer(params.id, params.version, params.config))
      )
  }),
  defineMethod({
    name: 'mcpServers.remove',
    permission: 'settings-write',
    params: McpServerTarget,
    handler: (params, context) =>
      onHost(context, async () => {
        await removeMcpServer(params.id)
        return { removed: params.id }
      })
  }),
  defineMethod({
    name: 'mcpServers.setAgentEnabled',
    permission: 'settings-write',
    params: McpServerSetAgentEnabled,
    handler: (params, context) =>
      onHost(context, async () =>
        changed(await setMcpServerAgentEnabled(params.id, params.agent, params.enabled))
      )
  }),
  defineMethod({
    name: 'mcpServers.setWorkspaces',
    permission: 'settings-write',
    params: McpServerSetWorkspaces,
    handler: (params, context) =>
      onHost(context, async () =>
        changed(await setMcpServerWorkspaces(params.id, params.workspaces, { base: params.base }))
      )
  }),
  defineMethod({
    // The servers agents keep in their own config on this host, for Settings to copy from.
    name: 'mcpServers.discover',
    permission: 'settings-write',
    params: null,
    handler: async () => {
      const [merged, targets] = await Promise.all([readAgentMcpServers(), mcpHostListTargets()])
      return {
        servers: discoveredMcpServers(
          merged,
          targets.map((entry) =>
            'url' in entry
              ? { name: entry.name, url: entry.url }
              : { name: entry.name, command: entry.command, args: entry.args }
          )
        )
      }
    }
  }),
  defineMethod({
    // Adds an agent's own server to the host list; the agent keeps its copy.
    name: 'mcpServers.copy',
    permission: 'settings-write',
    params: McpServerCopy,
    handler: (params, context) =>
      onHost(context, async () => {
        const found = (await readAgentMcpServers()).get(params.key)
        if (!found) {
          throw new McpServersError(
            'mcp_server_gone',
            'This server is no longer in its agent’s config. Refresh the list.'
          )
        }
        const servers = await addMcpServers([found.server], { nameGiven: false })
        return changed(servers[0]!)
      })
  }),
  defineMethod({
    // `quirky mcp connect` in an agent's MCP config. The answer carries saved values.
    name: 'mcpServers.connect',
    permission: 'workspace',
    params: McpServerConnect,
    handler: async (params, context): Promise<McpServerConnection> => {
      assertLocalCaller(context)
      const key = params.workspaceId === null ? null : mcpServerWorkspaceKeyOf(params.workspaceId)
      const server = await openMcpServerForLaunch(params.id, params.agent, key)
      if (!server) {
        return { on: false }
      }
      return 'url' in server
        ? { on: true, url: server.url, headers: server.headers ?? {} }
        : { on: true, command: server.command, args: server.args, env: server.env ?? {} }
    }
  })
]
