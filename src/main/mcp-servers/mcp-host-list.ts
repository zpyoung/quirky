// The host's own MCP server list: add, edit, remove and switch servers, and open one for a launch.
// Every write goes through changeMcpHostList, so concurrent edits from several clients serialize.
import { createHash, randomUUID } from 'node:crypto'
import { getSecretStore, hasSecretStore } from '../../shared/secret-store'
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
  mcpHostListEpoch,
  readMcpHostListFile,
  type StoredMcpServer
} from './mcp-host-list-file'

const gone = (): McpServersError =>
  new McpServersError('mcp_server_gone', 'This server is no longer on this host.')
const nameTaken = (name: string): McpServersError =>
  new McpServersError('mcp_server_name_taken', `This host already has a server named ${name}.`)
const secretsUnavailable = (): McpServersError =>
  new McpServersError(
    'mcp_server_secrets_unavailable',
    'This host can’t seal saved values (its keychain is unavailable), so it can’t keep headers, environment values, or keys in a URL or arguments.'
  )

/** Whether this host can seal saved values at rest. */
export async function canSaveMcpSecrets(): Promise<boolean> {
  if (!hasSecretStore()) {
    return false
  }
  const store = getSecretStore()
  return (await store.isEncryptionAvailable()) && (await store.describeProtectionGap()) === null
}

async function seal(values: Record<string, string>): Promise<Record<string, string>> {
  if (Object.keys(values).length === 0) {
    return {}
  }
  if (!(await canSaveMcpSecrets())) {
    throw secretsUnavailable()
  }
  const store = getSecretStore()
  try {
    const sealed = await Promise.all(
      Object.entries(values).map(async ([key, value]) => [
        key,
        (await store.encryptString(value)).toString('base64')
      ])
    )
    return Object.fromEntries(sealed)
  } catch {
    throw secretsUnavailable()
  }
}

/** The saved values in the clear; null when any can't be opened on this host. */
async function unseal(secrets: Record<string, string>): Promise<Record<string, string> | null> {
  const entries = Object.entries(secrets)
  if (entries.length === 0) {
    return {}
  }
  try {
    if (!(await canSaveMcpSecrets())) {
      return null
    }
    const store = getSecretStore()
    return Object.fromEntries(
      await Promise.all(
        entries.map(async ([key, value]) => [
          key,
          await store.decryptString(Buffer.from(value, 'base64'))
        ])
      )
    )
  } catch {
    return null
  }
}

type Target = { url: string } | { args: string[] }

/** The real URL or arguments of an entry whose stored copy is redacted; null when they don't open here. */
async function openTarget(entry: StoredMcpServer): Promise<Target | null> {
  if (!entry.sealedTarget) {
    return 'url' in entry ? { url: entry.url } : { args: entry.args }
  }
  const opened = (await unseal({ target: entry.sealedTarget }))?.target
  if (opened === undefined) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(opened)
    if (typeof parsed === 'object' && parsed !== null) {
      if ('url' in parsed && typeof parsed.url === 'string') {
        return { url: parsed.url }
      }
      if (
        'args' in parsed &&
        Array.isArray(parsed.args) &&
        parsed.args.every((arg): arg is string => typeof arg === 'string')
      ) {
        return { args: parsed.args }
      }
    }
  } catch {
    // An unreadable sealed target opens to nothing, like a value sealed on another computer.
  }
  return null
}

function viewOf(entry: StoredMcpServer): McpServer {
  return {
    id: entry.id,
    name: entry.name,
    detail: mcpServerDetail(entry),
    transport: 'url' in entry ? 'http' : 'command',
    secretNames: Object.keys(entry.secrets),
    targetSealed: entry.sealedTarget !== undefined,
    agentsOff: entry.agentsOff,
    workspaces: entry.workspaces
  }
}

/** The server's own settings and saved values, never its switches. */
function versionOf(entry: StoredMcpServer): string {
  const target = 'url' in entry ? ['url', entry.url] : ['command', entry.command, entry.args]
  return createHash('sha256')
    .update(JSON.stringify([entry.name, target, entry.secrets, entry.sealedTarget ?? null]))
    .digest('hex')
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
    const added = await Promise.all(
      configs.map((config) => {
        if (nameGiven && taken.has(config.name)) {
          throw nameTaken(config.name)
        }
        const name = freeMcpServerName(config.name, taken)
        taken.add(name)
        return storedFrom(
          mcpServerInputOf({ ...config, name }),
          {},
          { id: randomUUID(), agentsOff: [], workspaces }
        )
      })
    )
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
      previous
    )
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
} & ({ url: string } | { command: string; args: string[] })

/** The servers a session of `agent` in the workspace with `workspaceKey` gets. Never writes. */
export async function mcpServersForLaunch(
  agent: string,
  workspaceKey: string | null,
  folder = mcpHostListFolder()
): Promise<McpLaunchServer[]> {
  const { servers, agentsOff } = await readMcpHostListFile(folder)
  if (agentsOff.includes(agent)) {
    return []
  }
  return servers
    .filter((entry) => isMcpServerEnabledFor(entry, agent, workspaceKey))
    .map((entry) => {
      const shared = {
        id: entry.id,
        name: entry.name,
        hasSecrets: Object.keys(entry.secrets).length > 0 || entry.sealedTarget !== undefined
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
  const epoch = mcpHostListEpoch()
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
  if (mcpHostListEpoch() !== epoch) {
    return openMcpServerForLaunch(id, agent, workspaceKey, folder)
  }
  if (values === null || target === null) {
    return { kind: 'unsealable' }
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
