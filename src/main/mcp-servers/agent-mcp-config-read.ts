// The MCP servers agents keep in their own user-level config on this host.
import { createHash } from 'node:crypto'
import { access, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import {
  agentMcpConfigEntry,
  isQuirkyMcpBridge,
  mcpServerTargetKey,
  type AgentMcpConfigDialect,
  type McpServerConfig
} from '../../shared/mcp-servers/mcp-server-config'
import type { DiscoveredMcpServer } from '../../shared/mcp-servers/mcp-servers'
import { redactedMcpServerDetail } from '../../shared/mcp-servers/mcp-server-redaction'
import { resolveClaudeGlobalConfigFile } from '../claude/claude-folder-trust-file'
import { readUserClaudeConfigDir } from '../claude-accounts/claude-profile-paths'
import { hasCustomCodexHomeOverride } from '../codex/codex-real-home-path'

export async function claudeHasManagedMcpConfig(): Promise<boolean> {
  try {
    return (await stat('/Library/Application Support/ClaudeCode/managed-mcp.json')).isFile()
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

/** The agents whose own MCP config Quirky reads, in the order merged rows name them. */
export const MCP_CONFIG_AGENTS = ['claude', 'codex', 'copilot', 'amp', 'cursor', 'pi'] as const
export type McpConfigAgent = (typeof MCP_CONFIG_AGENTS)[number]

export type AgentMcpConfigFile = {
  path: string
  dialect: AgentMcpConfigDialect
  /** Where the servers sit in the parsed file. */
  serversPath: readonly string[]
}

export const MAX_AGENT_MCP_CONFIG_BYTES = 8 * 1024 * 1024

const envDir = (env: NodeJS.ProcessEnv, name: string): string | undefined =>
  env[name]?.trim() || undefined

async function claudeGlobalConfigFile(env: NodeJS.ProcessEnv, home: string): Promise<string> {
  const args = {
    env: {
      CLAUDE_CONFIG_DIR: readUserClaudeConfigDir(env),
      CLAUDE_CODE_CUSTOM_OAUTH_URL: env.CLAUDE_CODE_CUSTOM_OAUTH_URL
    },
    homeDir: home,
    style: 'posix' as const
  }
  const legacy = resolveClaudeGlobalConfigFile({ ...args, exists: () => true })
  const present = await access(legacy).then(
    () => true,
    () => false
  )
  return present ? legacy : resolveClaudeGlobalConfigFile({ ...args, exists: () => false })
}

async function configFileOf(
  agent: McpConfigAgent,
  env: NodeJS.ProcessEnv,
  home: string
): Promise<AgentMcpConfigFile> {
  switch (agent) {
    case 'claude':
      return {
        path: await claudeGlobalConfigFile(env, home),
        dialect: 'mcp-json',
        serversPath: ['mcpServers']
      }
    case 'codex': {
      // A CODEX_HOME Quirky launched this process with is not the user's own.
      const codexHome =
        hasCustomCodexHomeOverride(env) && env.CODEX_HOME
          ? env.CODEX_HOME.trim()
          : join(home, '.codex')
      return {
        path: join(codexHome, 'config.toml'),
        dialect: 'codex-toml',
        serversPath: ['mcp_servers']
      }
    }
    case 'copilot':
      return {
        path: join(envDir(env, 'COPILOT_HOME') ?? join(home, '.copilot'), 'mcp-config.json'),
        dialect: 'mcp-json',
        serversPath: ['mcpServers']
      }
    case 'amp':
      return {
        path: join(envDir(env, 'XDG_CONFIG_HOME') ?? join(home, '.config'), 'amp', 'settings.json'),
        dialect: 'mcp-json',
        serversPath: ['amp.mcpServers']
      }
    case 'cursor':
      return {
        path: join(envDir(env, 'CURSOR_CONFIG_DIR') ?? join(home, '.cursor'), 'mcp.json'),
        dialect: 'mcp-json',
        serversPath: ['mcpServers']
      }
    case 'pi':
      return {
        path: join(
          envDir(env, 'QUIRKY_PI_SOURCE_AGENT_DIR') ??
            envDir(env, 'PI_CODING_AGENT_DIR') ??
            join(home, '.pi', 'agent'),
          'mcp.json'
        ),
        dialect: 'mcp-json',
        serversPath: ['mcpServers']
      }
  }
}

export async function mcpTerminalConfigPath(
  agent: 'claude' | 'codex',
  env: NodeJS.ProcessEnv
): Promise<string> {
  return (await configFileOf(agent, env, env.HOME ?? homedir())).path
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

type ReadEntry = { configName: string; server: McpServerConfig }

async function readConfigFile(file: AgentMcpConfigFile): Promise<ReadEntry[]> {
  try {
    return parseAgentMcpConfig(file, await readFile(file.path, 'utf8'))
  } catch {
    return []
  }
}

function parseConfigServerBlock(
  file: AgentMcpConfigFile,
  text: string
): Record<string, unknown> | null {
  if (Buffer.byteLength(text, 'utf8') > MAX_AGENT_MCP_CONFIG_BYTES) {
    return null
  }
  let root: unknown
  try {
    if (file.dialect === 'codex-toml') {
      root = parseToml(text)
    } else {
      const errors: ParseError[] = []
      root = parseJsonc(text, errors, { allowTrailingComma: true })
      if (errors.length > 0) {
        return null
      }
    }
  } catch {
    return null
  }
  let block: unknown = root
  for (const key of file.serversPath) {
    block = record(block)?.[key]
  }
  return record(block)
}

export function parseAgentMcpConfig(file: AgentMcpConfigFile, text: string): ReadEntry[] {
  const servers = parseConfigServerBlock(file, text)
  if (!servers) {
    return []
  }
  return Object.entries(servers).flatMap(([configName, raw]) => {
    const read = agentMcpConfigEntry(configName, raw, file.dialect)
    return read && !read.disabled && !isQuirkyMcpBridge(read.server)
      ? [{ configName, server: read.server }]
      : []
  })
}

type Merged = {
  server: McpServerConfig
  agents: string[]
  files: string[]
  locations: { file: AgentMcpConfigFile; configName: string }[]
}

/** Opaque, stable for one server definition: its name and the whole config, secrets included. */
export function agentMcpConfigKey(server: McpServerConfig): string {
  return createHash('sha256').update(JSON.stringify(server)).digest('hex').slice(0, 32)
}

/** Every agent's own servers on this host, merged across agents by identical definition. */
export async function readAgentMcpServers(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): Promise<Map<string, Merged>> {
  const merged = new Map<string, Merged>()
  const reads = await Promise.all(
    MCP_CONFIG_AGENTS.map(async (agent) => {
      const file = await configFileOf(agent, env, home)
      return { agent, file, entries: await readConfigFile(file) }
    })
  )
  for (const { agent, file, entries } of reads) {
    for (const { configName, server } of entries) {
      const key = agentMcpConfigKey(server)
      const known = merged.get(key) ?? { server, agents: [], files: [], locations: [] }
      if (!known.agents.includes(agent)) {
        known.agents.push(agent)
      }
      if (!known.files.includes(file.path)) {
        known.files.push(file.path)
      }
      known.locations.push({ file, configName })
      merged.set(key, known)
    }
  }
  return merged
}

/** What mcpServers.discover answers, marking those the host list already has by URL or command. */
export function discoveredMcpServers(
  merged: ReadonlyMap<string, Merged>,
  hostTargets: readonly McpServerConfig[]
): DiscoveredMcpServer[] {
  const inList = new Set(hostTargets.map(mcpServerTargetKey))
  return [...merged].map(([key, { server, agents, files }]) => ({
    key,
    name: server.name,
    detail: redactedMcpServerDetail(server),
    transport: 'url' in server ? 'http' : 'command',
    agents,
    files,
    secretNames: Object.keys(('url' in server ? server.headers : server.env) ?? {}),
    canMove: true,
    inHostList: inList.has(mcpServerTargetKey(server))
  }))
}

/** The names an agent's own user config already gives servers, which a launch must not shadow. */
export async function agentOwnMcpServerNames(
  agent: McpConfigAgent,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  cwd?: string
): Promise<Set<string>> {
  const userConfig = await configFileOf(agent, env, home)
  const sources =
    agent === 'pi' && cwd
      ? [userConfig, { ...userConfig, path: join(cwd, '.pi', 'mcp.json') }]
      : [userConfig]
  const names = await Promise.all(
    sources.map(async (file) => {
      try {
        const block = parseConfigServerBlock(file, await readFile(file.path, 'utf8'))
        return block ? Object.keys(block) : []
      } catch {
        return []
      }
    })
  )
  return new Set(names.flat())
}

export async function readMcpTerminalConfigNames(
  agent: 'claude' | 'codex',
  path: string
): Promise<Set<string>> {
  const file: AgentMcpConfigFile =
    agent === 'claude'
      ? { path, dialect: 'mcp-json', serversPath: ['mcpServers'] }
      : { path, dialect: 'codex-toml', serversPath: ['mcp_servers'] }
  try {
    const block = parseConfigServerBlock(file, await readFile(path, 'utf8'))
    return new Set(block ? Object.keys(block) : [])
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return new Set()
    }
    throw error
  }
}

export function isMcpConfigAgent(agent: string): agent is McpConfigAgent {
  return MCP_CONFIG_AGENTS.some((known) => known === agent)
}
