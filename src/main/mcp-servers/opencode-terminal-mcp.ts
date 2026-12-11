import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import {
  OPENCODE_NATIVE_PROMPT_VERSIONS,
  type OpenCodeCliCapabilities
} from '../../shared/opencode-cli-version'
import { readNodeFileWithinLimit } from '../../shared/node-bounded-file-reader'
import { tokenizeStartupCommand } from '../../shared/tui-agent-startup-shell'
import { readDeliveredMcpServers } from './mcp-launch-servers'

const MAX_CONFIG_SIZE = 8 * 1024 * 1024
const OPENCODE_CONFIG_NAMES = ['opencode.json', 'opencode.jsonc'] as const

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function readServerNames(value: unknown, names: Set<string>) {
  if (!record(value) || !record(value.mcp)) {
    return
  }
  for (const [name, config] of Object.entries(value.mcp)) {
    if (name === 'servers' && record(config) && typeof config.type !== 'string') {
      for (const nested of Object.keys(config)) {
        names.add(nested)
      }
    } else if (record(config)) {
      names.add(name)
    }
  }
}

async function openCodeOwnMcpNames(env: NodeJS.ProcessEnv, cwd?: string): Promise<Set<string>> {
  const roots = new Set([
    join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'opencode')
  ])
  if (env.OPENCODE_CONFIG_DIR) {
    roots.add(env.OPENCODE_CONFIG_DIR)
  }
  for (let dir = cwd; dir; dir = dirname(dir)) {
    roots.add(dir)
    roots.add(join(dir, '.opencode'))
    if (dirname(dir) === dir) {
      break
    }
  }
  const paths = [...roots].flatMap((dir) => OPENCODE_CONFIG_NAMES.map((name) => join(dir, name)))
  if (env.OPENCODE_CONFIG) {
    paths.push(env.OPENCODE_CONFIG)
  }
  const names = new Set<string>()
  for (const path of paths) {
    try {
      const { buffer } = await readNodeFileWithinLimit(path, MAX_CONFIG_SIZE)
      const errors: ParseError[] = []
      const parsed: unknown = parseJsonc(buffer.toString('utf8'), errors, {
        allowTrailingComma: true
      })
      if (errors.length > 0) {
        throw new Error('OpenCode config is not readable')
      }
      readServerNames(parsed, names)
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !('code' in error) ||
        (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')
      ) {
        throw error
      }
    }
  }
  return names
}

export async function planOpenCodeTerminalMcp(input: {
  command: string
  worktreeId: string | null
  cwd?: string
  env: NodeJS.ProcessEnv
  capabilities: OpenCodeCliCapabilities
}): Promise<{ command: string; configContent: string } | null> {
  try {
    const { capabilities, env } = input
    if (capabilities.pluginApi === 'unknown') {
      return null
    }
    const parsed = tokenizeStartupCommand(input.command, 'posix')
    if (!parsed.ok || !parsed.spans[0] || parsed.spans[0].divergesFromShell) {
      return null
    }
    const agent = basename(parsed.tokens[0] ?? '')
    if (agent !== 'opencode' && agent !== 'opencode2') {
      return null
    }
    let command = input.command
    const v2 = capabilities.pluginApi === 'v2'
    if (
      v2 &&
      parsed.tokens.some((token) => token === '--server' || token.startsWith('--server='))
    ) {
      return null
    }
    if (v2 && !parsed.tokens.includes('--standalone')) {
      if (!OPENCODE_NATIVE_PROMPT_VERSIONS.some((version) => version === capabilities.version)) {
        return null
      }
      const insertion = parsed.spans[0].end
      command = `${command.slice(0, insertion)} --standalone${command.slice(insertion)}`
    }
    const inline: unknown = env.OPENCODE_CONFIG_CONTENT
      ? JSON.parse(env.OPENCODE_CONFIG_CONTENT)
      : {}
    if (!record(inline) || (inline.mcp !== undefined && !record(inline.mcp))) {
      return null
    }
    const existing = record(inline.mcp) ? inline.mcp : {}
    if (v2 && existing.servers !== undefined && !record(existing.servers)) {
      return null
    }
    const nested = record(existing.servers) ? existing.servers : {}
    const listed = await readDeliveredMcpServers({ agent, worktreeId: input.worktreeId, env })
    if (listed.length === 0) {
      return null
    }
    const own = await openCodeOwnMcpNames(env, input.cwd)
    readServerNames(inline, own)
    const hostServers = Object.fromEntries(
      listed
        .filter(({ name }) => !own.has(name))
        .map((server) => [
          server.name,
          'url' in server
            ? { type: 'remote', url: server.url, ...(v2 ? {} : { enabled: true }) }
            : {
                type: 'local',
                command: [server.command, ...server.args],
                environment: server.env,
                ...(v2 ? {} : { enabled: true })
              }
        ])
    )
    if (Object.keys(hostServers).length === 0) {
      return null
    }
    const mcp = v2
      ? { ...existing, servers: { ...nested, ...hostServers } }
      : { ...existing, ...hostServers }
    return { command, configContent: JSON.stringify({ ...inline, mcp }) }
  } catch {
    return null
  }
}
