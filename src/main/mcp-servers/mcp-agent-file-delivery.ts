import { createHash } from 'node:crypto'
import { mkdir, stat } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import {
  MCP_AGENT_CONFIG_DELIVERY,
  MCP_AGENT_CONFIG_WORKSPACE_ENV,
  MCP_SERVER_ID_PATTERN,
  type McpAgentConfigDelivery,
  type McpAgentConfigDeliveryAgent
} from '../../shared/mcp-servers/mcp-servers'
import { McpServersError } from '../../shared/mcp-servers/mcp-servers-error'
import { quoteStartupArg, tokenizeStartupCommand } from '../../shared/tui-agent-startup-shell'
import {
  createRegularFileIfAbsent,
  replaceRegularFilePreservingEdits,
  snapshotSingleLinkFile
} from '../ipc/filesystem/replace-regular-file-preserving-edits'
import { MAX_AGENT_MCP_CONFIG_BYTES } from './agent-mcp-config-read'
import { editManagedAgentMcpFile, type AgentFileMcpBridge } from './mcp-agent-file-edit'
import {
  createMcpAgentFileGrant,
  editMcpAgentFileGrants,
  mcpAgentFileProof,
  mcpAgentWorkspaceSeal,
  readMcpAgentFileGrants,
  type McpAgentFileGrant
} from './mcp-agent-file-grants'
import {
  isMcpAgentConfigDeliveryAgent,
  probeMcpAgentConfigDelivery,
  userMcpAgentConfigPath
} from './mcp-agent-file-locations'
import { readMcpHostListFile, type McpHostListFile } from './mcp-host-list-file'
import { quirkyMcpBridgeLauncher } from './mcp-launch-servers'

function view(
  agent: McpAgentConfigDeliveryAgent,
  grant?: McpAgentFileGrant
): McpAgentConfigDelivery {
  return {
    agent,
    path: grant?.enabled ? grant.path : userMcpAgentConfigPath(agent),
    enabled: grant?.enabled ?? false,
    needsReview: grant?.needsReview
  }
}

export async function mcpAgentFileDeliveryList(): Promise<McpAgentConfigDelivery[]> {
  const states = await readMcpAgentFileGrants()
  return MCP_AGENT_CONFIG_DELIVERY.map((agent) => view(agent, states.get(agent)))
}

function bridge(grant: McpAgentFileGrant, key: string, id: string): AgentFileMcpBridge {
  const entry: AgentFileMcpBridge = {
    command: grant.launcher,
    args: [
      'mcp',
      'connect',
      id,
      '--agent',
      grant.agent,
      '--agent-file',
      mcpAgentFileProof(grant, key, id)
    ],
    env: { QUIRKY_USER_DATA_PATH: grant.userDataPath }
  }
  if (grant.agent === 'grok') {
    // smol-toml decodes tables to null-prototype objects.
    Object.setPrototypeOf(entry, null)
    Object.setPrototypeOf(entry.env, null)
  }
  return entry
}

function bridgeId(grant: McpAgentFileGrant, key: string, value: unknown): string | null {
  if (!value || typeof value !== 'object' || !('args' in value) || !Array.isArray(value.args)) {
    return null
  }
  const id: unknown = value.args[2]
  return typeof id === 'string' &&
    MCP_SERVER_ID_PATTERN.test(id) &&
    value.args[6] === mcpAgentFileProof(grant, key, id)
    ? id
    : null
}

function wantedEntries(grant: McpAgentFileGrant, list: McpHostListFile) {
  const desired = new Map<string, { name: string; entry: AgentFileMcpBridge }>()
  if (grant.enabled && !list.agentsOff.includes(grant.agent)) {
    for (const server of list.servers) {
      if (
        server.agentsOff.includes(grant.agent) ||
        (!server.workspaces.later && server.workspaces.on.length === 0)
      ) {
        continue
      }
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([grant.userDataPath, server.id]))
        .digest('hex')
        .slice(0, 12)
      const key = `${server.name.slice(0, 44)}-quirky-${fingerprint}`
      desired.set(key, { name: server.name, entry: bridge(grant, key, server.id) })
    }
  }
  return desired
}

async function configDirectoryIdentity(path: string): Promise<string> {
  const enclosing = await stat(dirname(path))
  if (!enclosing.isDirectory()) {
    throw new Error('The agent’s MCP config parent is not a directory.')
  }
  return `${enclosing.dev}:${enclosing.ino}`
}

async function syncFile(grant: McpAgentFileGrant, list: McpHostListFile): Promise<boolean> {
  if ((await configDirectoryIdentity(grant.path)) !== grant.directoryIdentity) {
    return false
  }
  const desired = wantedEntries(grant, list)
  const original = await snapshotSingleLinkFile(grant.path, MAX_AGENT_MCP_CONFIG_BYTES).catch(
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
  )
  if (!original && desired.size === 0) {
    return true
  }
  const source = original?.bytes.toString('utf8') ?? (grant.agent === 'grok' ? '' : '{}\n')
  if (original && !Buffer.from(source, 'utf8').equals(original.bytes)) {
    return false
  }
  let editedBridgeRetained = false
  const edited = editManagedAgentMcpFile({
    agent: grant.agent,
    source,
    desired,
    owns: (key, value) => {
      const id = bridgeId(grant, key, value)
      const exactlyOwned = id !== null && isDeepStrictEqual(value, bridge(grant, key, id))
      editedBridgeRetained ||= id !== null && !exactlyOwned
      return exactlyOwned
    }
  })
  if (!edited || Buffer.byteLength(edited.text, 'utf8') > MAX_AGENT_MCP_CONFIG_BYTES) {
    return false
  }
  if (edited.text === source) {
    return !edited.needsReview && !editedBridgeRetained
  }
  const published = original
    ? (
        await replaceRegularFilePreservingEdits({
          path: grant.path,
          expected: original,
          contents: edited.text,
          maximumBytes: MAX_AGENT_MCP_CONFIG_BYTES,
          recoveryPrefix: '.quirky-mcp-managed-',
          beforePublish: async () =>
            (await configDirectoryIdentity(grant.path)) === grant.directoryIdentity
        })
      ).published
    : (await configDirectoryIdentity(grant.path)) === grant.directoryIdentity &&
      (await createRegularFileIfAbsent(grant.path, edited.text, 0o600))
  return published && !edited.needsReview && !editedBridgeRetained
}

async function reconcile(grant: McpAgentFileGrant, list: McpHostListFile): Promise<boolean> {
  return syncFile(grant, list).catch(() => false)
}

export async function setMcpAgentFileDelivery(input: {
  agent: McpAgentConfigDeliveryAgent
  path: string
  enabled: boolean
}): Promise<McpAgentConfigDelivery> {
  const { agent, enabled, path } = input
  if (!isAbsolute(path)) {
    throw new McpServersError('mcp_server_invalid', 'The agent’s config path must be absolute.')
  }
  return editMcpAgentFileGrants(async (grants, save) => {
    const existing = grants.get(agent)
    if (path !== (existing?.enabled ? existing.path : userMcpAgentConfigPath(agent))) {
      throw new McpServersError(
        'mcp_server_stale',
        'The agent’s config location changed. Review the current path before trying again.'
      )
    }
    let grant = existing
    if (enabled && !grant?.enabled) {
      const host = quirkyMcpBridgeLauncher()
      if (!host || !(await probeMcpAgentConfigDelivery(agent))) {
        throw new McpServersError(
          'mcp_server_invalid',
          'This host does not have a compatible agent CLI for file delivery.'
        )
      }
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      const directoryIdentity = await configDirectoryIdentity(path)
      grant =
        grant &&
        grant.path === path &&
        grant.launcher === host.launcher &&
        grant.userDataPath === host.userDataPath &&
        grant.directoryIdentity === directoryIdentity
          ? { ...grant, enabled: true }
          : createMcpAgentFileGrant({ ...host, agent, directoryIdentity, enabled, path })
    } else if (grant && !enabled) {
      grant = { ...grant, enabled: false }
    }
    if (!grant) {
      return view(agent)
    }
    grants.set(agent, grant)
    // Authorization is durable before file publication; revocation remains effective when cleanup cannot write.
    await save()
    grant.needsReview = !(await reconcile(grant, await readMcpHostListFile()))
    await save()
    return view(agent, grant)
  })
}

let queued = false
let syncing = false
export function refreshEnabledMcpAgentFiles(): void {
  queued = true
  if (syncing) {
    return
  }
  syncing = true
  void (async () => {
    while (queued) {
      queued = false
      const current = await readMcpAgentFileGrants()
      if (![...current.values()].some(({ enabled }) => enabled)) {
        continue
      }
      await editMcpAgentFileGrants(async (grants, save) => {
        const list = await readMcpHostListFile()
        let statusChanged = false
        for (const grant of grants.values()) {
          if (grant.enabled) {
            const needsReview = !(await reconcile(grant, list))
            if (typeof grant.needsReview !== 'boolean' || grant.needsReview !== needsReview) {
              grant.needsReview = needsReview
              statusChanged = true
            }
          }
        }
        if (statusChanged) {
          await save()
        }
      })
    }
  })()
    .catch(() => undefined)
    .finally(() => {
      syncing = false
      if (queued) {
        refreshEnabledMcpAgentFiles()
      }
    })
}

export function planAgentFileMcpLaunch(input: {
  agent: string | undefined
  command: string | undefined
  env?: Record<string, string>
  envToDelete: string[]
  cwd?: string
  worktreeId?: string
  connectionId?: string
}): Promise<{ command: string; env: Record<string, string> | undefined }> | null {
  const { agent, command, connectionId } = input
  if (!command || connectionId || !isMcpAgentConfigDeliveryAgent(agent)) {
    return null
  }
  return prepare(input, agent, command)
}

type FileLaunchInput = Parameters<typeof planAgentFileMcpLaunch>[0]
async function prepare(
  input: FileLaunchInput,
  agent: McpAgentConfigDeliveryAgent,
  command: string
): Promise<{ command: string; env: Record<string, string> | undefined }> {
  const unchanged = { command, env: input.env }
  try {
    const grant = (await readMcpAgentFileGrants()).get(agent)
    if (!grant?.enabled) {
      return unchanged
    }
    const env = { ...process.env, ...input.env }
    for (const key of input.envToDelete) {
      delete env[key]
    }
    if (grant.path !== userMcpAgentConfigPath(agent, env)) {
      return unchanged
    }
    const parsed = tokenizeStartupCommand(command, 'posix')
    const span = parsed.ok ? parsed.spans[0] : undefined
    const executable = parsed.ok ? parsed.tokens[0] : undefined
    if (!span || span.divergesFromShell || !executable) {
      return unchanged
    }
    const program = await probeMcpAgentConfigDelivery(agent, { executable, env, cwd: input.cwd })
    if (!program) {
      return unchanged
    }
    const active = await editMcpAgentFileGrants(async (grants) => {
      const current = grants.get(agent)
      return (
        current?.enabled &&
        current.secret === grant.secret &&
        (await reconcile(current, await readMcpHostListFile()))
      )
    })
    if (!active) {
      return unchanged
    }
    const workspace = input.worktreeId ?? null
    return {
      command: `${quoteStartupArg(program, 'posix')}${command.slice(span.end)}`,
      env: {
        ...unchanged.env,
        [MCP_AGENT_CONFIG_WORKSPACE_ENV]: JSON.stringify([
          agent,
          workspace,
          mcpAgentWorkspaceSeal(grant, workspace)
        ])
      }
    }
  } catch {
    return unchanged
  }
}
