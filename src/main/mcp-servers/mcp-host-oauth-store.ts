import { runKeyedSerializedOperation } from '../cli/keyed-promise-queue'
import { McpServersError } from '../../shared/mcp-servers/mcp-servers-error'
import { changeMcpHostList, mcpHostListFolder, readMcpHostListFile } from './mcp-host-list-file'
import {
  canSaveMcpSecrets,
  openTarget,
  seal,
  secretsUnavailable,
  unseal,
  versionOf
} from './mcp-server-secret-values'
import {
  createMcpOAuthExchange,
  mcpOAuthAccessHeader,
  mcpOAuthGrantSchema,
  type McpOAuthGrant
} from './mcp-oauth-grant'

const gone = () => new McpServersError('mcp_server_gone', 'This server is no longer on this host.')

type McpOAuthTarget = { id: string; url: string; version: string; encrypted: string | undefined }

const oauthNeeded = () =>
  new McpServersError(
    'mcp_server_secrets_unavailable',
    'This MCP server needs a new sign-in in Settings > MCP Servers.'
  )

export async function loadMcpOAuthTarget(
  id: string,
  folder = mcpHostListFolder()
): Promise<McpOAuthTarget> {
  const entry = (await readMcpHostListFile(folder)).servers.find((server) => server.id === id)
  if (!entry || !('url' in entry)) {
    throw gone()
  }
  if (!(await canSaveMcpSecrets())) {
    throw secretsUnavailable()
  }
  if (Object.keys(entry.secrets).some((key) => key.toLowerCase() === 'authorization')) {
    throw new McpServersError(
      'mcp_server_invalid',
      'Remove the saved Authorization header before signing in.'
    )
  }
  const target = await openTarget(entry)
  if (!target || !('url' in target)) {
    throw secretsUnavailable()
  }
  return { id, url: target.url, version: versionOf(entry), encrypted: entry.sealedOAuth }
}

export function saveMcpOAuthGrant(
  target: McpOAuthTarget,
  grant: McpOAuthGrant,
  signal?: AbortSignal,
  folder = mcpHostListFolder()
): Promise<string> {
  return changeMcpHostList(async (servers) => {
    signal?.throwIfAborted()
    const entry = servers.find((server) => server.id === target.id)
    if (
      !entry ||
      !('url' in entry) ||
      versionOf(entry) !== target.version ||
      entry.sealedOAuth !== target.encrypted
    ) {
      throw new McpServersError(
        'mcp_server_stale',
        'This MCP server changed during sign-in. Try again.'
      )
    }
    const json = JSON.stringify(grant)
    if (Buffer.byteLength(json, 'utf8') > 256 * 1024) {
      throw new McpServersError(
        'mcp_server_invalid',
        'The MCP provider returned too much sign-in data.'
      )
    }
    const { grant: encrypted } = await seal({ grant: json })
    signal?.throwIfAborted()
    return {
      servers: servers.map((server) =>
        server === entry ? { ...entry, sealedOAuth: encrypted } : server
      ),
      result: encrypted
    }
  }, folder)
}

const mcpOAuthRefresh = new Map<string, Promise<void>>()

export function oauthAccessForLaunch(
  id: string,
  url: string,
  folder: string
): Promise<{ header: string; seal: string } | null> {
  return runKeyedSerializedOperation(mcpOAuthRefresh, `${folder}\0${id}`, async () => {
    const target = await loadMcpOAuthTarget(id, folder)
    if (!target.encrypted || target.url !== url) {
      return null
    }
    try {
      const raw = (await unseal({ grant: target.encrypted }))?.grant
      const grant = mcpOAuthGrantSchema.parse(raw ? JSON.parse(raw) : null)
      const serverUrl = new URL(url)
      if (grant.url !== serverUrl.href) {
        return null
      }
      if (grant.expiresAt === null || grant.expiresAt - Date.now() > 15_000) {
        return { header: mcpOAuthAccessHeader(grant.tokens), seal: target.encrypted }
      }
      if (!grant.tokens.refresh_token) {
        throw oauthNeeded()
      }
      const exchange = createMcpOAuthExchange({
        url: serverUrl,
        issuerOrigin: grant.issuerOrigin,
        callback: grant.callback,
        saved: grant
      })
      const refreshed = await exchange.finish()
      const encrypted = await saveMcpOAuthGrant(target, refreshed, undefined, folder)
      return { header: mcpOAuthAccessHeader(refreshed.tokens), seal: encrypted }
    } catch {
      throw oauthNeeded()
    }
  })
}

export function clearMcpOAuthGrant(serverId: string): Promise<void> {
  return changeMcpHostList((servers) => {
    const current = servers.find(({ id }) => id === serverId)
    if (!current || !('url' in current)) {
      throw gone()
    }
    return {
      servers: current.sealedOAuth
        ? servers.map((entry) =>
            entry === current ? { ...current, sealedOAuth: undefined } : entry
          )
        : servers,
      result: undefined
    }
  })
}
