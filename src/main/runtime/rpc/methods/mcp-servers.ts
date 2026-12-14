// mcpServers.*: the host's own MCP server list, for any of the user's clients. Every write tells
// the other clients to re-read.
import {
  McpServerAdd,
  McpServerConnect,
  McpServerCopy,
  McpServerOAuthAttempt,
  McpServerOAuthFinish,
  McpServerOAuthStart,
  McpServerPreviewPaste,
  McpServerSetAgentDelivery,
  McpServerSessionRestartCheck,
  McpServerSetAgentConfigDelivery,
  McpServerSetAgentEnabled,
  McpServerSetWorkspaces,
  McpServerTarget,
  McpServerUpdate
} from '../../../../shared/rpc-contract/mcp-servers-params'
import {
  MCP_TERMINAL_DELIVERY_AGENTS,
  mcpServerWorkspaceKeyOf,
  type McpServer,
  type McpServerConnection
} from '../../../../shared/mcp-servers/mcp-servers'
import { McpServersError } from '../../../../shared/mcp-servers/mcp-servers-error'
import { McpServerConfigSchema } from '../../../../shared/mcp-servers/mcp-server-config'
import { parseMcpServersPaste } from '../../../../shared/mcp-servers/mcp-server-paste'
import { redactedMcpServerDetail } from '../../../../shared/mcp-servers/mcp-server-redaction'
import {
  addMcpServers,
  mcpHostListTargets,
  mcpServerDetails,
  openMcpServerForLaunch,
  readMcpHostList,
  removeMcpServer,
  setMcpAgentDelivery,
  setMcpServerAgentEnabled,
  setMcpServerWorkspaces,
  updateMcpServer
} from '../../../mcp-servers/mcp-host-list'
import { listStaleMcpTerminals } from '../../../mcp-servers/mcp-terminal-staleness'
import { mcpHostListEpoch } from '../../../mcp-servers/mcp-host-list-file'
import {
  mcpAgentFileDeliveryList,
  refreshEnabledMcpAgentFiles,
  setMcpAgentFileDelivery
} from '../../../mcp-servers/mcp-agent-file-delivery'
import { mayConnectFromMcpAgentFile } from '../../../mcp-servers/mcp-agent-file-connection'
import {
  discoveredMcpServers,
  readAgentMcpServers
} from '../../../mcp-servers/agent-mcp-config-read'
import { moveAgentMcpServer } from '../../../mcp-servers/agent-mcp-config-move'
import {
  cancelMcpOAuthSignIn,
  finishMcpOAuthSignIn,
  mcpOAuthSignInStatus,
  signOutMcpOAuth,
  startMcpOAuthSignIn
} from '../../../mcp-servers/mcp-oauth-sign-in'
import { STRUCTURED_AGENT_IDS } from '../../structured-agent-ids'
import { MERCURY_SUPERVISOR_AGENT } from '../../../../shared/mercury-profiles'
import { defineMethod, type RpcContext } from '../core'

// the Mercury supervisor's tools come only from its execution-policy grant
const CHAT_MCP_ENGINES = STRUCTURED_AGENT_IDS.filter(
  (agent) => agent !== 'pi' && agent !== MERCURY_SUPERVISOR_AGENT
)

const mcpOAuthOwner = (context: RpcContext): string =>
  context.pairedDeviceId ? `device:${context.pairedDeviceId}` : 'owner'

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
      refreshEnabledMcpAgentFiles()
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

const isTransportFree = (context: RpcContext): boolean =>
  context.clientKind === undefined && context.pairedDeviceId === undefined

/** This host's own desktop or CLI: no paired device, phone or remote runtime client. */
function isOwnerCaller(context: RpcContext): boolean {
  return (
    isTransportFree(context) &&
    (context.caller?.kind === 'desktop' || context.caller?.kind === 'local-cli')
  )
}

/**
 * The answer carries saved values, so only this host's own CLI (beside its agents) is served; any
 * caller without that proven identity is refused. The SSH relay's CLI bridge never reaches this
 * method: it dispatches only its orchestration whitelist (legacy-relay-cli-server.ts).
 */
export function assertMcpConnectCaller(
  context: Pick<RpcContext, 'caller' | 'clientKind' | 'pairedDeviceId'>
): void {
  if (
    context.caller?.kind !== 'local-cli' ||
    context.clientKind !== undefined ||
    context.pairedDeviceId !== undefined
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
    handler: (_params, context) =>
      onHost(context, async () => {
        const list = {
          ...(await readMcpHostList()),
          chatAgents: CHAT_MCP_ENGINES,
          terminalAgents: MCP_TERMINAL_DELIVERY_AGENTS,
          reportsStaleTerminals: true,
          ...(context.clientKind === 'mobile'
            ? {}
            : { agentConfigDelivery: await mcpAgentFileDeliveryList().catch(() => undefined) })
        }
        // A server's URL or command line stays on this host's own desktop and CLI.
        return isOwnerCaller(context)
          ? list
          : { ...list, servers: list.servers.map((server) => ({ ...server, detail: '' })) }
      })
  }),
  defineMethod({
    name: 'mcpServers.sessions.stale',
    permission: 'workspace',
    params: null,
    handler: (_params, context) => listStaleMcpTerminals(context.runtime)
  }),
  defineMethod({
    name: 'mcpServers.sessions.confirmRestart',
    permission: 'workspace',
    params: McpServerSessionRestartCheck,
    handler: async (params, context) =>
      (await listStaleMcpTerminals(context.runtime, params)).find((row) => row.idle) ?? null
  }),
  defineMethod({
    name: 'mcpServers.setAgentConfigDelivery',
    permission: 'settings-write',
    params: McpServerSetAgentConfigDelivery,
    handler: async (params, context) => {
      const configDelivery = await setMcpAgentFileDelivery(params)
      context.runtime.notifyMcpServersChanged()
      return configDelivery
    }
  }),
  defineMethod({
    // Whether the host gives an agent's terminals any of its servers.
    name: 'mcpServers.setAgentDelivery',
    permission: 'settings-write',
    params: McpServerSetAgentDelivery,
    handler: (params, context) =>
      onHost(context, async () => ({
        agentsOff: await setMcpAgentDelivery(params.agent, params.enabled)
      }))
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
        detail: redactedMcpServerDetail(server),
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
      return { servers: discoveredMcpServers(merged, targets) }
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
    name: 'mcpServers.move',
    permission: 'settings-write',
    params: McpServerCopy,
    handler: (params, context) => onHost(context, () => moveAgentMcpServer(params.key))
  }),
  defineMethod({
    name: 'mcpServers.oauth.start',
    permission: 'settings-write',
    params: McpServerOAuthStart,
    handler: (params, context) =>
      startMcpOAuthSignIn(mcpOAuthOwner(context), params.id, params.issuer, () =>
        context.runtime.notifyMcpServersChanged()
      )
  }),
  defineMethod({
    name: 'mcpServers.oauth.status',
    permission: 'settings-write',
    params: McpServerOAuthAttempt,
    handler: async (params, context) => ({
      status: mcpOAuthSignInStatus(mcpOAuthOwner(context), params.attemptId)
    })
  }),
  defineMethod({
    name: 'mcpServers.oauth.finish',
    permission: 'settings-write',
    params: McpServerOAuthFinish,
    handler: async (params, context) => ({
      status: await finishMcpOAuthSignIn(mcpOAuthOwner(context), params.attemptId, params.redirect)
    })
  }),
  defineMethod({
    name: 'mcpServers.oauth.cancel',
    permission: 'settings-write',
    params: McpServerOAuthAttempt,
    handler: async (params, context) => {
      cancelMcpOAuthSignIn(mcpOAuthOwner(context), params.attemptId)
      return { cancelled: true }
    }
  }),
  defineMethod({
    name: 'mcpServers.oauth.signOut',
    permission: 'settings-write',
    params: McpServerTarget,
    handler: (params, context) =>
      onHost(context, async () => {
        await signOutMcpOAuth(params.id)
        return { signedOut: true }
      })
  }),
  defineMethod({
    // `quirky mcp connect` in an agent's MCP config. The answer carries saved values.
    name: 'mcpServers.connect',
    permission: 'workspace',
    params: McpServerConnect,
    handler: async (params, context): Promise<McpServerConnection> => {
      assertMcpConnectCaller(context)
      if (
        params.agentFile &&
        !(await mayConnectFromMcpAgentFile(context.runtime, {
          ...params,
          agentFile: params.agentFile
        }))
      ) {
        return { on: false }
      }
      const key = params.workspaceId === null ? null : mcpServerWorkspaceKeyOf(params.workspaceId)
      const opened = await openMcpServerForLaunch(params.id, params.agent, key)
      if (opened.kind === 'off') {
        return { on: false }
      }
      if (opened.kind === 'unsealable') {
        // An error, not "off": the agent then shows the server failed to start instead of empty.
        throw new McpServersError(
          'mcp_server_secrets_unavailable',
          'This server’s saved values don’t open on this host. Enter them again in Settings > MCP Servers.'
        )
      }
      const server = opened.config
      return 'url' in server
        ? { on: true, url: server.url, headers: server.headers ?? {} }
        : { on: true, command: server.command, args: server.args, env: server.env ?? {} }
    }
  })
]
