// The MCP servers a host gives the agents it launches: one list per host, with which agents and
// workspaces each server is on for. Saved header and env values never leave the host's vault.
import { z } from 'zod'
import { isFloatingWorkspaceId } from '../floating-workspace-worktree'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../workspace-scope'
import { getRepoIdFromWorktreeId } from '../worktree/id'

export { MCP_SERVERS_RUNTIME_CAPABILITY } from './mcp-servers-capability'

export const MCP_SERVER_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/
export const MCP_SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
export const MCP_SERVER_HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
export const MCP_SERVER_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/
/** An agent's id as the host names it; loose, so a newer client's agents pass an older host. */
export const MCP_SERVER_AGENT_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/** The agents whose terminals Quirky hands its servers to, in the order Settings lists them. */
export const MCP_SERVER_AGENTS = ['claude', 'codex'] as const
export type McpServerAgent = (typeof MCP_SERVER_AGENTS)[number]

export const MCP_AGENT_CONFIG_DELIVERY = ['cursor', 'droid', 'grok', 'antigravity'] as const
export type McpAgentConfigDeliveryAgent = (typeof MCP_AGENT_CONFIG_DELIVERY)[number]

export type McpAgentConfigDelivery = {
  agent: McpAgentConfigDeliveryAgent
  path: string
  enabled: boolean
  needsReview?: boolean
}

/** Only a Quirky terminal launch supplies this workspace scope to file-configured bridges. */
export const MCP_AGENT_CONFIG_WORKSPACE_ENV = 'QUIRKY_MCP_AGENT_CONFIG_WORKSPACE'

export const MCP_TERMINAL_DELIVERY_AGENTS = [
  ...MCP_SERVER_AGENTS,
  'copilot',
  'amp',
  'opencode',
  'opencode2',
  'pi',
  ...MCP_AGENT_CONFIG_DELIVERY
] as const

export function isMcpServerAgent(agent: string): agent is McpServerAgent {
  return MCP_SERVER_AGENTS.some((known) => known === agent)
}

/** A repo id, or `folder:<id>` for a folder workspace; never a worktree id, so a choice holds for
 *  every worktree of the repo. */
const WorkspaceKey = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (key) => !key.includes('::') && !key.startsWith('worktree:'),
    'Name a repo or folder workspace, not a worktree'
  )

/**
 * Where a server is on: a workspace in `on` has it, one in `off` doesn't, and any other (one added
 * later) follows `later`. "All workspaces" is `{ later: true, on: [], off: [] }`.
 */
export const McpServerWorkspacesSchema = z
  .strictObject({
    later: z.boolean(),
    on: z.array(WorkspaceKey).max(1000),
    off: z.array(WorkspaceKey).max(1000)
  })
  .refine(({ on, off }) => {
    const offKeys = new Set(off)
    return !on.some((key) => offKeys.has(key))
  }, 'A workspace is either on or off')
export type McpServerWorkspaces = z.infer<typeof McpServerWorkspacesSchema>

export const ALL_MCP_SERVER_WORKSPACES: McpServerWorkspaces = { later: true, on: [], off: [] }

const Text = z
  .string()
  .max(4096)
  .refine((value) => !value.includes('\0'))

function urlUserinfo(value: string): string | null {
  const authority = /^https?:\/\/[/\\]*([^/?#\\]*)/i.exec(value)?.[1]
  if (authority === undefined) {
    return null
  }
  const at = authority.lastIndexOf('@')
  return at === -1 ? '' : authority.slice(0, at)
}

export const McpServerUrlSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      new URL(value)
      const userinfo = urlUserinfo(value)
      return userinfo === '' || userinfo === ':'
    } catch {
      return false
    }
  }, 'Use an HTTP or HTTPS URL without embedded credentials')

const Executable = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => value.trim() === value && !/[\r\n\0]/.test(value), 'Enter one executable path')

const ServerName = z
  .string()
  .regex(MCP_SERVER_NAME_PATTERN, 'A server name is letters, digits, - and _')

const SecretRow = z
  .strictObject({
    key: z.string().min(1).max(256),
    value: Text.optional(),
    keep: z.literal(true).optional()
  })
  .refine(
    (row) => (row.keep === true) !== (row.value !== undefined),
    'Enter a value or keep a saved value'
  )
export type McpServerSecretInput = z.infer<typeof SecretRow>

/** What an editor or a paste sends: secret rows carry a new value, or `keep` a saved one. */
export const McpServerInputSchema = z.union([
  z.strictObject({
    name: ServerName,
    url: McpServerUrlSchema,
    transport: z.literal('http'),
    headers: z.array(SecretRow).max(64)
  }),
  z.strictObject({
    name: ServerName,
    command: Executable,
    args: z.array(Text).max(64),
    env: z.array(SecretRow).max(64)
  })
])
export type McpServerInput = z.infer<typeof McpServerInputSchema>

/** Why the editor can't save `input`, or null. */
export function mcpServerInputError(input: McpServerInput): string | null {
  if (!McpServerInputSchema.safeParse(input).success) {
    return 'Enter a valid server name and URL or executable.'
  }
  const remote = 'url' in input
  const rows = remote ? input.headers : input.env
  const names = rows.map((row) => (remote ? row.key.toLowerCase() : row.key))
  if (new Set(names).size !== rows.length) {
    return 'Each header or environment name must be unique.'
  }
  const pattern = remote ? MCP_SERVER_HEADER_NAME_PATTERN : MCP_SERVER_ENV_NAME_PATTERN
  if (
    rows.some(
      (row) =>
        !pattern.test(row.key) ||
        (!row.keep && !row.value) ||
        (remote && /[\r\n]/.test(row.value ?? ''))
    )
  ) {
    return 'Enter a valid name and value for every row, or remove the row.'
  }
  return null
}

/** One server in a host's list, as a client shows it. Saved values appear only as names. */
export type McpServer = {
  /** Stable across renames. */
  id: string
  name: string
  /** The URL, or the command line that starts it. */
  detail: string
  transport: 'http' | 'command'
  /** Header names (HTTP) or env names (command) with a saved value in the host's vault. */
  secretNames: string[]
  /** The URL or arguments carried a key or token, so `detail` is redacted and the real one sealed. */
  targetSealed: boolean
  /** Agents it's off for; on for every other agent. */
  agentsOff: string[]
  workspaces: McpServerWorkspaces
  /** Absent for commands and hosts without OAuth; tokens stay on the host. */
  oauthSignedIn?: boolean
}

export type McpServerMaskedSecret = { key: string; configured: boolean }

/** The editor's view: the server's settings with saved values masked, and the version a save sends. */
export type McpServerDetails = {
  id: string
  version: string
  server: { name: string } & (
    | { url: string; transport: 'http'; headers: McpServerMaskedSecret[] }
    | { command: string; args: string[]; env: McpServerMaskedSecret[] }
  )
}

/** What mcpServers.list answers. */
export type McpHostList = {
  servers: McpServer[]
  /** False when this host can't seal saved values, so servers that need them can't be added. */
  canSaveSecrets: boolean
  /** Agents the host gives none of its servers to, whatever each server says. */
  agentsOff: string[]
  /** Engines that receive this host list in Chat. Absent on terminal-only hosts. */
  chatAgents?: readonly string[]
  terminalAgents?: readonly string[]
  reportsStaleTerminals?: boolean
  agentConfigDelivery?: McpAgentConfigDelivery[]
}

export type StaleMcpTerminal = {
  handle: string
  ptyId: string
  incarnationId: string
  worktreeId: string
  tabId: string
  leafId: string
  title: string
  agent: 'claude' | 'codex'
  idle: boolean
}

/**
 * What `quirky mcp connect` bridges an agent's stdio to: nothing (off for that agent or workspace),
 * an HTTP address with its saved headers, or the command with its saved env. It carries secrets, so
 * it's never logged.
 */
export type McpServerConnection =
  | { on: false }
  | { on: true; url: string; headers: Record<string, string> }
  | { on: true; command: string; args: string[]; env: Record<string, string> }

export type McpOAuthAttemptStatus = 'waiting' | 'finishing' | 'signed-in' | 'failed' | 'cancelled'

/** A server set up in an agent's own config, merged across agents by URL or command. */
export type DiscoveredMcpServer = {
  /** Opaque; names this entry to mcpServers.copy. */
  key: string
  name: string
  detail: string
  transport: 'http' | 'command'
  agents: string[]
  /** The absolute config paths it came from. */
  files: string[]
  /** Names of headers or env vars it sets; their values move to the vault on Copy. */
  secretNames: string[]
  /** True when the host list already has a server with this URL or command. */
  inHostList: boolean
  /** Newer hosts can move an active agent config entry instead of copying it. */
  canMove?: boolean
}

export const MCP_SERVER_TYPED_FAILURE_CODES = [
  'mcp_server_gone',
  'mcp_server_name_taken',
  'mcp_server_stale',
  'mcp_server_invalid',
  'mcp_server_secrets_unavailable',
  'mcp_server_not_for_caller'
] as const
export type McpServerTypedFailureCode = (typeof MCP_SERVER_TYPED_FAILURE_CODES)[number]

export function isMcpServerTypedFailureCode(code: string): code is McpServerTypedFailureCode {
  return MCP_SERVER_TYPED_FAILURE_CODES.some((entry) => entry === code)
}

/**
 * The key a session's workspace has in a server's workspaces: the repo of its worktree, or the
 * folder workspace itself; null for a session in no workspace (the floating one).
 */
export function mcpServerWorkspaceKeyOf(workspaceId: string): string | null {
  const id = normalizeWorkspaceSessionKeyToWorkspaceId(workspaceId)
  if (isFloatingWorkspaceId(id)) {
    return null
  }
  return id.startsWith('folder:') ? id : getRepoIdFromWorktreeId(id)
}

/** Whether a server is on in the workspace with this key; one named nowhere follows `later`. */
export function isMcpServerOnInWorkspace(
  workspaces: McpServerWorkspaces,
  key: string | null
): boolean {
  if (key !== null && workspaces.on.includes(key)) {
    return true
  }
  if (key !== null && workspaces.off.includes(key)) {
    return false
  }
  return workspaces.later
}

export function isMcpServerEnabledFor(
  server: Pick<McpServer, 'agentsOff' | 'workspaces'>,
  agent: string,
  workspaceKey: string | null
): boolean {
  return (
    !server.agentsOff.includes(agent) && isMcpServerOnInWorkspace(server.workspaces, workspaceKey)
  )
}

export function chatMcpServers(list: McpHostList, agent: string, workspaceId: string): McpServer[] {
  if (list.agentsOff.includes(agent)) {
    return []
  }
  const key = mcpServerWorkspaceKeyOf(workspaceId)
  return list.servers.filter((server) => isMcpServerEnabledFor(server, agent, key))
}

/**
 * `next` applied onto `stored` as the edit it was from `base`: only the workspaces (and `later`)
 * the editor changed take `next`'s value, so another client's save since `base` survives.
 */
export function mergeMcpServerWorkspaces(
  stored: McpServerWorkspaces,
  base: McpServerWorkspaces,
  next: McpServerWorkspaces
): McpServerWorkspaces {
  const later = base.later === next.later ? stored.later : next.later
  const lookup = ({ later: byDefault, on, off }: McpServerWorkspaces) => {
    const onSet = new Set(on)
    const offSet = new Set(off)
    return (key: string): boolean => onSet.has(key) || (byDefault && !offSet.has(key))
  }
  const [inStored, inBase, inNext] = [lookup(stored), lookup(base), lookup(next)]
  const keys = new Set([stored, base, next].flatMap((value) => [...value.on, ...value.off]))
  const isOn = (key: string): boolean => (inBase(key) === inNext(key) ? inStored(key) : inNext(key))
  return later
    ? { later, on: [], off: [...keys].filter((key) => !isOn(key)) }
    : { later, on: [...keys].filter(isOn), off: [] }
}

/** The URL, or the command line that starts it. */
export function mcpServerDetail(
  server: { url: string } | { command: string; args: readonly string[] }
): string {
  return 'url' in server ? server.url : [server.command, ...server.args].join(' ')
}

const NAME_NOISE = new Set([
  'mcp',
  'server',
  'servers',
  'api',
  'www',
  'app',
  'com',
  'io',
  'dev',
  'ai'
])

const meaningful = (words: readonly string[]): string =>
  words
    .map((word) => word.toLowerCase().replace(/[^a-z0-9]/g, ''))
    .filter((word) => word && !NAME_NOISE.has(word))
    .join('-')
    .slice(0, 64)

/** A short name from a URL's host or a command's package: mcp.notion.com → notion. */
export function mcpServerNameFrom(detail: string): string {
  let name: string
  try {
    name = meaningful(new URL(detail).hostname.split('.'))
  } catch {
    const parts = detail.trim().split(/\s+/)
    const pkg = parts.find((part, index) => index > 0 && !part.startsWith('-')) ?? parts[0] ?? ''
    const [scope, base] = pkg.startsWith('@') ? pkg.slice(1).split('/') : [undefined, pkg]
    const words = (base ?? '').replace(/@[^@]*$/, '').split(/[-_.]/)
    name = meaningful(words) || meaningful([scope ?? ''])
  }
  return MCP_SERVER_NAME_PATTERN.test(name) ? name : 'server'
}

/** `name`, or the first of name-2, name-3… that nothing in `taken` uses. */
export function freeMcpServerName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) {
    return name
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${name.slice(0, 64 - `-${n}`.length)}-${n}`
    if (!taken.has(candidate)) {
      return candidate
    }
  }
}
