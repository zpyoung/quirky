// The host's own MCP server list: add, edit, remove and switch servers, and open one for a launch.
// Every write goes through changeMcpHostList, so concurrent edits from several clients serialize.
import { randomUUID } from 'node:crypto'
import {
  ALL_MCP_SERVER_WORKSPACES,
  freeMcpServerName,
  isMcpServerEnabledFor,
  mcpServerDetail,
  mcpServerInputError,
  McpServerWorkspacesSchema,
  mergeMcpServerWorkspaces,
  type McpHostList,
  type McpServer,
  type McpServerDetails,
  type McpServerInput,
  type McpServerWorkspaces
} from '../../shared/mcp-servers/mcp-servers'
import { mcpServerInputOf, type McpServerConfig } from '../../shared/mcp-servers/mcp-server-config'
import { McpServersError } from '../../shared/mcp-servers/mcp-servers-error'
import { redactMcpArgs, redactMcpUrl } from '../../shared/mcp-servers/mcp-server-redaction'
import {
  changeMcpHostList,
  mcpHostListFolder,
  readMcpHostListFile,
  type McpHostListFile,
  type StoredMcpServer
} from './mcp-host-list-file'
import { canSaveMcpSecrets, openTarget, seal, unseal, versionOf } from './mcp-server-secret-values'
import { oauthAccessForLaunch } from './mcp-host-oauth-store'

const gone = (): McpServersError =>
  new McpServersError('mcp_server_gone', 'This server is no longer on this host.')
const nameTaken = (name: string): McpServersError =>
  new McpServersError('mcp_server_name_taken', `This host already has a server named ${name}.`)

function viewOf(entry: StoredMcpServer): McpServer {
  return {
    id: entry.id,
    name: entry.name,
    detail: mcpServerDetail(entry),
    transport: 'url' in entry ? 'http' : 'command',
    secretNames: Object.keys(entry.secrets),
    targetSealed: entry.sealedTarget !== undefined,
    agentsOff: entry.agentsOff,
    ...('url' in entry ? { oauthSignedIn: Boolean(entry.sealedOAuth) } : {}),
    workspaces: entry.workspaces
  }
}

export async function readMcpHostList(folder = mcpHostListFolder()): Promise<McpHostList> {
  const file = await readMcpHostListFile(folder)
  if (file.idsAssigned) {
    await changeMcpHostList((servers) => ({ servers, result: undefined }), folder)
    return readMcpHostList(folder)
  }
  return {
    servers: file.servers.map(viewOf),
    canSaveSecrets: await canSaveMcpSecrets(),
    agentsOff: file.agentsOff
  }
}

/** A stored entry from new settings: `kept` supplies the saved values a `keep` row names. */
async function storedFrom(
  input: McpServerInput,
  kept: Record<string, string>,
  base: Pick<StoredMcpServer, 'id' | 'agentsOff' | 'workspaces'>
): Promise<StoredMcpServer> {
  const error = mcpServerInputError(input)
  if (error) {
    throw new McpServersError('mcp_server_invalid', error)
  }
  const rows = 'url' in input ? input.headers : input.env
  const fresh: Record<string, string> = {}
  const secrets: Record<string, string> = {}
  for (const row of rows) {
    if (row.keep) {
      const saved = kept[row.key]
      if (saved === undefined) {
        throw new McpServersError(
          'mcp_server_stale',
          `There's no saved value for ${row.key} anymore. Enter it again.`
        )
      }
      secrets[row.key] = saved
    } else if (row.value !== undefined) {
      fresh[row.key] = row.value
    }
  }
  Object.assign(secrets, await seal(fresh))
  // A key or token in the URL or arguments is sealed whole; the file and every client see a redacted copy.
  const redacted = 'url' in input ? redactMcpUrl(input.url) : redactMcpArgs(input.args)
  const real = 'url' in input ? input.url : input.args
  const sealed =
    JSON.stringify(redacted) === JSON.stringify(real)
      ? {}
      : {
          sealedTarget: (
            await seal({
              target: JSON.stringify('url' in input ? { url: input.url } : { args: input.args })
            })
          ).target
        }
  return 'url' in input
    ? { ...base, name: input.name, url: redactMcpUrl(input.url), secrets, ...sealed }
    : {
        ...base,
        name: input.name,
        command: input.command,
        args: redactMcpArgs(input.args),
        secrets,
        ...sealed
      }
}

/** `input` with a URL or arguments the editor showed redacted (and left alone) put back to the real ones. */
async function withRealTarget(
  input: McpServerInput,
  previous: StoredMcpServer
): Promise<McpServerInput> {
  if (!previous.sealedTarget) {
    return input
  }
  const shownUnchanged =
    'url' in input && 'url' in previous
      ? input.url === previous.url
      : 'command' in input &&
        'command' in previous &&
        JSON.stringify(input.args) === JSON.stringify(previous.args)
  if (!shownUnchanged) {
    return input
  }
  const real = await openTarget(previous)
  if (!real) {
    throw new McpServersError(
      'mcp_server_secrets_unavailable',
      'The saved URL or arguments of this server don’t open on this host. Enter them again.'
    )
  }
  if ('url' in input && 'url' in real) {
    return { ...input, url: real.url }
  }
  return 'command' in input && 'args' in real ? { ...input, args: real.args } : input
}

/**
 * Adds each server. A name the user typed (`nameGiven`) is refused when taken; a paste's own
 * names move to the first free one.
 */
export async function addMcpServers(
  configs: readonly McpServerConfig[],
  {
    nameGiven,
    workspaces = ALL_MCP_SERVER_WORKSPACES
  }: { nameGiven: boolean; workspaces?: McpServerWorkspaces },
  folder = mcpHostListFolder()
): Promise<McpServer[]> {
  return changeMcpHostList(async (servers) => {
    const taken = new Set(servers.map((server) => server.name))
    const added: StoredMcpServer[] = []
    for (const config of configs) {
      if (nameGiven && taken.has(config.name)) {
        throw nameTaken(config.name)
      }
      const name = freeMcpServerName(config.name, taken)
      taken.add(name)
      added.push(
        await storedFrom(
          mcpServerInputOf({ ...config, name }),
          {},
          { id: randomUUID(), agentsOff: [], workspaces }
        )
      )
    }
    return { servers: [...servers, ...added], result: added.map(viewOf) }
  }, folder)
}

/** The editor's view: saved values masked, with the version its save must send. */
export async function mcpServerDetails(
  id: string,
  folder = mcpHostListFolder()
): Promise<McpServerDetails> {
  const entry = (await readMcpHostListFile(folder)).servers.find((server) => server.id === id)
  if (!entry) {
    throw gone()
  }
  const masked = Object.keys(entry.secrets).map((key) => ({ key, configured: true }))
  return {
    id,
    version: versionOf(entry),
    server:
      'url' in entry
        ? { name: entry.name, url: entry.url, transport: 'http', headers: masked }
        : { name: entry.name, command: entry.command, args: entry.args, env: masked }
  }
}

/** The editor's save; an edit to this server since `version` refuses. Switches aren't covered. */
export async function updateMcpServer(
  id: string,
  version: string,
  input: McpServerInput,
  folder = mcpHostListFolder()
): Promise<McpServer> {
  return changeMcpHostList(async (servers) => {
    const previous = servers.find((server) => server.id === id)
    if (!previous) {
      throw gone()
    }
    if (versionOf(previous) !== version) {
      throw new McpServersError(
        'mcp_server_stale',
        'This server changed since the editor opened. Reopen it before saving.'
      )
    }
    if (servers.some((server) => server !== previous && server.name === input.name)) {
      throw nameTaken(input.name)
    }
    // Saved values carry over only when the target is unchanged, so a header never follows a server to a new URL.
    const sameTarget =
      'url' in previous && 'url' in input
        ? previous.url === input.url
        : 'command' in previous && 'command' in input
    const next = await storedFrom(
      await withRealTarget(input, previous),
      sameTarget ? previous.secrets : {},
      { id: previous.id, agentsOff: previous.agentsOff, workspaces: previous.workspaces }
    )
    if (
      sameTarget &&
      'url' in next &&
      'url' in previous &&
      previous.sealedOAuth &&
      !Object.keys(next.secrets).some((key) => key.toLowerCase() === 'authorization')
    ) {
      next.sealedOAuth = previous.sealedOAuth
    }
    return {
      servers: servers.map((server) => (server === previous ? next : server)),
      result: viewOf(next)
    }
  }, folder)
}

/** Removing a server deletes its saved values with it. */
export async function removeMcpServer(id: string, folder = mcpHostListFolder()): Promise<void> {
  await changeMcpHostList((servers) => {
    if (!servers.some((server) => server.id === id)) {
      throw gone()
    }
    return { servers: servers.filter((server) => server.id !== id), result: undefined }
  }, folder)
}

function changeSwitches(
  id: string,
  change: (entry: StoredMcpServer) => StoredMcpServer,
  folder: string
): Promise<McpServer> {
  return changeMcpHostList((servers) => {
    const entry = servers.find((server) => server.id === id)
    if (!entry) {
      throw gone()
    }
    const next = change(entry)
    return {
      servers:
        next === entry ? servers : servers.map((server) => (server === entry ? next : server)),
      result: viewOf(next)
    }
  }, folder)
}

export function setMcpServerAgentEnabled(
  id: string,
  agent: string,
  enabled: boolean,
  folder = mcpHostListFolder()
): Promise<McpServer> {
  return changeSwitches(
    id,
    (entry) => {
      if (entry.agentsOff.includes(agent) !== enabled) {
        return entry
      }
      const off = entry.agentsOff.filter((other) => other !== agent)
      return { ...entry, agentsOff: enabled ? off : [...off, agent] }
    },
    folder
  )
}

/**
 * With `base` (the choice the editor showed), only what the editor changed is written, so a save
 * from another client since then survives; without it, `workspaces` replaces the choice.
 */
export function setMcpServerWorkspaces(
  id: string,
  workspaces: McpServerWorkspaces,
  { base, folder = mcpHostListFolder() }: { base?: McpServerWorkspaces; folder?: string } = {}
): Promise<McpServer> {
  return changeSwitches(
    id,
    (entry) => {
      // Parsed again: a merge past the schema's caps would read back as on nowhere.
      const next = base
        ? McpServerWorkspacesSchema.parse(
            mergeMcpServerWorkspaces(entry.workspaces, base, workspaces)
          )
        : workspaces
      return JSON.stringify(next) === JSON.stringify(entry.workspaces)
        ? entry
        : { ...entry, workspaces: next }
    },
    folder
  )
}

/** A server a launch gets: its settings and whether it has saved values. Never the values. */
export type McpLaunchServer = {
  id: string
  name: string
  hasSecrets: boolean
  version?: string
} & ({ url: string } | { command: string; args: string[] })

/** The servers a session of `agent` in the workspace with `workspaceKey` gets. Never writes. */
export function mcpServersForLaunch(
  agent: string,
  workspaceKey: string | null,
  file: McpHostListFile,
  includeVersions: boolean
): McpLaunchServer[] {
  const { servers, agentsOff } = file
  if (agentsOff.includes(agent)) {
    return []
  }
  return servers
    .filter((entry) => isMcpServerEnabledFor(entry, agent, workspaceKey))
    .map((entry) => {
      const shared = {
        id: entry.id,
        name: entry.name,
        ...(includeVersions
          ? { version: `${versionOf(entry)}:${'url' in entry && !!entry.sealedOAuth}` }
          : {}),
        hasSecrets:
          Object.keys(entry.secrets).length > 0 ||
          entry.sealedTarget !== undefined ||
          ('url' in entry && entry.sealedOAuth !== undefined)
      }
      return 'url' in entry
        ? { ...shared, url: entry.url }
        : { ...shared, command: entry.command, args: entry.args }
    })
}

export type OpenedMcpServer =
  | { kind: 'off' }
  | { kind: 'unsealable' }
  | { kind: 'on'; config: McpServerConfig }

/**
 * The server with `id` with its saved values opened, as a session of `agent` in the workspace
 * with `workspaceKey` gets it: off when it's off there or gone, unsealable when its saved values
 * don't open on this host.
 */
export async function openMcpServerForLaunch(
  id: string,
  agent: string,
  workspaceKey: string | null,
  folder = mcpHostListFolder()
): Promise<OpenedMcpServer> {
  const file = await readMcpHostListFile(folder)
  const entry = file.servers.find((server) => server.id === id)
  if (
    !entry ||
    file.agentsOff.includes(agent) ||
    !isMcpServerEnabledFor(entry, agent, workspaceKey)
  ) {
    return { kind: 'off' }
  }
  const [values, target] = await Promise.all([unseal(entry.secrets), openTarget(entry)])
  if (values === null || target === null) {
    return { kind: 'unsealable' }
  }
  // Opening the provider can yield while an editor changes or disables this server.
  const currentFile = await readMcpHostListFile(folder)
  const admitted = currentFile.servers.find((server) => server.id === id)
  if (
    !admitted ||
    currentFile.agentsOff.includes(agent) ||
    !isMcpServerEnabledFor(admitted, agent, workspaceKey)
  ) {
    return { kind: 'off' }
  }
  if (
    versionOf(admitted) !== versionOf(entry) ||
    ('url' in entry && 'url' in admitted && admitted.sealedOAuth !== entry.sealedOAuth)
  ) {
    return { kind: 'unsealable' }
  }
  if ('url' in entry && entry.sealedOAuth && 'url' in target) {
    const authorization = await oauthAccessForLaunch(id, target.url, folder)
    const latest = await readMcpHostListFile(folder)
    const current = latest.servers.find((server) => server.id === id)
    if (
      !current ||
      latest.agentsOff.includes(agent) ||
      !isMcpServerEnabledFor(current, agent, workspaceKey)
    ) {
      return { kind: 'off' }
    }
    if (
      !authorization ||
      !('url' in current) ||
      current.sealedOAuth !== authorization.seal ||
      versionOf(current) !== versionOf(entry)
    ) {
      return { kind: 'unsealable' }
    }
    values.Authorization = authorization.header
  }
  const config: McpServerConfig =
    'url' in entry
      ? { name: entry.name, url: 'url' in target ? target.url : entry.url, headers: values }
      : {
          name: entry.name,
          command: entry.command,
          args: 'args' in target ? target.args : entry.args,
          env: values
        }
  return { kind: 'on', config }
}

/** Every server's URL or command line, to mark agents' own servers the list already has. */
export async function mcpHostListTargets(folder = mcpHostListFolder()): Promise<McpServerConfig[]> {
  return Promise.all(
    (await readMcpHostListFile(folder)).servers.map(async (entry) => {
      const target = await openTarget(entry)
      return 'url' in entry
        ? { name: entry.name, url: target && 'url' in target ? target.url : entry.url }
        : {
            name: entry.name,
            command: entry.command,
            args: target && 'args' in target ? target.args : entry.args
          }
    })
  )
}

/** Whether the host gives `agent` any of its servers at all; on for every agent until switched off. */
export async function setMcpAgentDelivery(
  agent: string,
  enabled: boolean,
  folder = mcpHostListFolder()
): Promise<string[]> {
  return changeMcpHostList((servers, file) => {
    if (file.agentsOff.includes(agent) !== enabled) {
      return { servers, result: file.agentsOff }
    }
    const off = file.agentsOff.filter((other) => other !== agent)
    const agentsOff = enabled ? off : [...off, agent]
    return { servers, agentsOff, result: agentsOff }
  }, folder)
}
