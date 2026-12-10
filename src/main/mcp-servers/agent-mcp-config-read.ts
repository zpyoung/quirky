// The MCP servers agents keep in their own user-level config on this host, read so Settings can
// list them and copy one into the host list. Read only: Quirky never edits an agent's own file.
import { createHash } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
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

/** The agents whose own MCP config Quirky reads, in the order merged rows name them. */
export const MCP_CONFIG_AGENTS = ['claude', 'codex', 'copilot', 'amp', 'cursor'] as const
export type McpConfigAgent = (typeof MCP_CONFIG_AGENTS)[number]

type ConfigFile = {
  path: string
  dialect: AgentMcpConfigDialect
  /** Where the servers sit in the parsed file. */
  serversPath: readonly string[]
}

const MAX_CONFIG_BYTES = 8 * 1024 * 1024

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
): Promise<ConfigFile> {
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
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

type ReadEntry = { configName: string; server: McpServerConfig }

async function readConfigFile(file: ConfigFile): Promise<ReadEntry[]> {
  let text: string
  try {
    text = await readFile(file.path, 'utf8')
  } catch {
    return []
  }
  if (text.length > MAX_CONFIG_BYTES) {
    return []
  }
  let root: unknown
  try {
    if (file.dialect === 'codex-toml') {
      root = parseToml(text)
    } else {
      const errors: ParseError[] = []
      root = parseJsonc(text, errors, { allowTrailingComma: true })
      if (errors.length > 0) {
        return []
      }
    }
  } catch {
    return []
  }
  let block: unknown = root
  for (const key of file.serversPath) {
    block = record(block)?.[key]
  }
  const servers = record(block)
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

type Merged = { server: McpServerConfig; agents: string[]; files: string[] }

/** Opaque, stable for one server definition: its name and the whole config, secrets included. */
function keyOf(server: McpServerConfig): string {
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
    for (const { server } of entries) {
      const key = keyOf(server)
      const known = merged.get(key) ?? { server, agents: [], files: [] }
      if (!known.agents.includes(agent)) {
        known.agents.push(agent)
      }
      if (!known.files.includes(file.path)) {
        known.files.push(file.path)
      }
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
    inHostList: inList.has(mcpServerTargetKey(server))
  }))
}

/** The names an agent's own user config already gives servers, which a launch must not shadow. */
export async function agentOwnMcpServerNames(
  agent: McpConfigAgent,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir()
): Promise<Set<string>> {
  const entries = await readConfigFile(await configFileOf(agent, env, home))
  return new Set(entries.map((entry) => entry.configName))
}

export function isMcpConfigAgent(agent: string): agent is McpConfigAgent {
  return MCP_CONFIG_AGENTS.some((known) => known === agent)
}
