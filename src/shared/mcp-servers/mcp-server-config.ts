// One MCP server with its saved values in the clear: what a paste or an agent's config yields and
// what the host's vault opens to. It exists in memory on the host only; clients see `McpServer`.
import { z } from 'zod'
import {
  MCP_SERVER_ENV_NAME_PATTERN,
  MCP_SERVER_HEADER_NAME_PATTERN,
  MCP_SERVER_NAME_PATTERN,
  McpServerUrlSchema,
  mcpServerNameFrom,
  type McpServerInput
} from './mcp-servers'

const Text = z
  .string()
  .max(4096)
  .refine((value) => !value.includes('\0'))

export const McpServerConfigSchema = z.union([
  z.object({
    name: z.string().regex(MCP_SERVER_NAME_PATTERN),
    url: McpServerUrlSchema,
    headers: z
      .record(
        z.string().regex(MCP_SERVER_HEADER_NAME_PATTERN),
        Text.refine((value) => !/[\r\n]/.test(value))
      )
      .optional()
  }),
  z.object({
    name: z.string().regex(MCP_SERVER_NAME_PATTERN),
    command: z
      .string()
      .min(1)
      .max(1024)
      .refine((value) => value.trim() === value && !/[\r\n\0]/.test(value)),
    args: z.array(Text).max(64),
    env: z.record(z.string().regex(MCP_SERVER_ENV_NAME_PATTERN), Text).optional()
  })
])
export type McpServerConfig = z.infer<typeof McpServerConfigSchema>

/** The config as editor input, every saved value given outright. */
export function mcpServerInputOf(config: McpServerConfig): McpServerInput {
  const rows = (values: Record<string, string> | undefined) =>
    Object.entries(values ?? {}).map(([key, value]) => ({ key, value }))
  return 'url' in config
    ? { name: config.name, url: config.url, transport: 'http', headers: rows(config.headers) }
    : { name: config.name, command: config.command, args: config.args, env: rows(config.env) }
}

/**
 * - `mcp-json`: the `mcpServers` family (Claude Code, Cursor, Copilot, Amp, pasted JSON).
 * - `codex-toml`: Codex's `[mcp_servers.<name>]` tables.
 */
export type AgentMcpConfigDialect = 'mcp-json' | 'codex-toml'

export type AgentMcpConfigEntry = {
  /** The entry's key in the agent's config, as written there. */
  configName: string
  server: McpServerConfig
  /** The agent keeps the entry but doesn't start it. */
  disabled: boolean
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

/** A string map, undefined when absent or empty, null when any value isn't a string. */
function stringMap(value: unknown): Record<string, string> | undefined | null {
  if (value === undefined) {
    return undefined
  }
  const entries = record(value)
  if (!entries) {
    return null
  }
  const out: Record<string, string> = {}
  for (const [key, item] of Object.entries(entries)) {
    if (typeof item !== 'string') {
      return null
    }
    out[key] = item
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function stringList(value: unknown): string[] | null {
  if (value === undefined) {
    return []
  }
  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : null
}

/** Quirky's server names are narrower than agents' keys (`my.server`, `My Server`). */
export function mcpServerNameFromConfigName(configName: string, fallbackDetail: string): string {
  if (MCP_SERVER_NAME_PATTERN.test(configName)) {
    return configName
  }
  const cleaned = configName
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^[^A-Za-z0-9]+/, '')
    .replace(/-+$/, '')
    .slice(0, 64)
  return MCP_SERVER_NAME_PATTERN.test(cleaned) ? cleaned : mcpServerNameFrom(fallbackDetail)
}

type ServerFields =
  | { url: string; headers?: Record<string, string> }
  | { command: string; args: string[]; env?: Record<string, string> }

function remoteFields(url: unknown, headers: unknown): ServerFields | null {
  const headerMap = stringMap(headers)
  if (typeof url !== 'string' || headerMap === null) {
    return null
  }
  return { url, ...(headerMap ? { headers: headerMap } : {}) }
}

function commandFields(command: unknown, args: unknown, env: unknown): ServerFields | null {
  const argList = stringList(args)
  const envMap = stringMap(env)
  if (typeof command !== 'string' || argList === null || envMap === null) {
    return null
  }
  return { command, args: argList, ...(envMap ? { env: envMap } : {}) }
}

// Keys an entry may hold beside the ones read into Quirky's shape. Anything else (tool filters,
// OAuth clients, token files, working folders) changes what the server does, so the entry stays
// with its agent rather than being copied without it.
const HARMLESS_KEYS: Record<AgentMcpConfigDialect, ReadonlySet<string>> = {
  'mcp-json': new Set(['type', 'transport', 'enabled', 'disabled', 'timeout', 'description']),
  'codex-toml': new Set([
    'enabled',
    'startup_timeout_sec',
    'startup_timeout_ms',
    'tool_timeout_sec'
  ])
}

const READ_KEYS: Record<AgentMcpConfigDialect, ReadonlySet<string>> = {
  'mcp-json': new Set(['command', 'args', 'env', 'url', 'httpUrl', 'serverUrl', 'headers']),
  'codex-toml': new Set(['command', 'args', 'env', 'url', 'http_headers'])
}

function carriesEveryKey(entry: Record<string, unknown>, dialect: AgentMcpConfigDialect): boolean {
  return Object.entries(entry).every(
    ([key, value]) =>
      READ_KEYS[dialect].has(key) ||
      HARMLESS_KEYS[dialect].has(key) ||
      // Copilot writes `tools: ["*"]` for "every tool".
      (key === 'tools' && Array.isArray(value) && value.length === 1 && value[0] === '*')
  )
}

// `${VAR}` and `${env:VAR}` are filled in by the agent from its environment when it starts.
const substitutes = (value: string): boolean => /\$\{[^}]*\}|\{(env|file):[^}]*\}/.test(value)

function fieldsSubstitute(fields: ServerFields): boolean {
  const values =
    'url' in fields
      ? [fields.url, ...Object.values(fields.headers ?? {})]
      : [fields.command, ...fields.args, ...Object.values(fields.env ?? {})]
  return values.some(substitutes)
}

const isStreamableHttp = (type: unknown): boolean =>
  type === undefined || type === 'http' || type === 'streamable-http'

function mcpJsonFields(entry: Record<string, unknown>): ServerFields | null {
  const type = entry.type ?? entry.transport
  if (typeof entry.command === 'string') {
    // `local` is Copilot's name for stdio.
    return type === undefined || type === 'stdio' || type === 'local'
      ? commandFields(entry.command, entry.args, entry.env)
      : null
  }
  if (entry.httpUrl !== undefined) {
    const readsHttpUrl =
      type === undefined || (isStreamableHttp(type) && (entry.url ?? entry.serverUrl) === undefined)
    return readsHttpUrl ? remoteFields(entry.httpUrl, entry.headers) : null
  }
  return isStreamableHttp(type) ? remoteFields(entry.url ?? entry.serverUrl, entry.headers) : null
}

function tomlFields(entry: Record<string, unknown>): ServerFields | null {
  if (typeof entry.command === 'string') {
    return commandFields(entry.command, entry.args, entry.env)
  }
  return remoteFields(entry.url, entry.http_headers)
}

/**
 * Null when Quirky can't run the entry exactly as its agent does: SSE, a key it would drop (tool
 * filters, OAuth client, token file, working folder), a value the agent substitutes, a bad value.
 */
export function agentMcpConfigEntry(
  configName: string,
  raw: unknown,
  dialect: AgentMcpConfigDialect
): AgentMcpConfigEntry | null {
  const entry = record(raw)
  if (!entry || !carriesEveryKey(entry, dialect)) {
    return null
  }
  const fields = dialect === 'codex-toml' ? tomlFields(entry) : mcpJsonFields(entry)
  if (!fields || fieldsSubstitute(fields)) {
    return null
  }
  const detail = 'url' in fields ? fields.url : [fields.command, ...fields.args].join(' ')
  const parsed = McpServerConfigSchema.safeParse({
    name: mcpServerNameFromConfigName(configName, detail),
    ...fields
  })
  return parsed.success
    ? {
        configName,
        server: parsed.data,
        disabled: entry.enabled === false || entry.disabled === true
      }
    : null
}

/** A server's identity across configs: its URL, or its command line. */
export function mcpServerTargetKey(server: McpServerConfig): string {
  return JSON.stringify(
    'url' in server ? ['url', server.url] : ['command', server.command, server.args]
  )
}

const QUIRKY_LAUNCHER = /(^|[\\/])quirky(-[a-z]+)?$/i

/** Whether the server is Quirky's own `quirky mcp connect` bridge, which it never lists as an agent's. */
export function isQuirkyMcpBridge(server: McpServerConfig): boolean {
  if ('url' in server) {
    return false
  }
  const words = [server.command, ...server.args]
  return (
    server.env?.QUIRKY_USER_DATA_PATH !== undefined ||
    words.some(
      (word, index) =>
        QUIRKY_LAUNCHER.test(word) && words[index + 1] === 'mcp' && words[index + 2] === 'connect'
    )
  )
}
