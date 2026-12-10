// Hands the host's MCP servers to an agent CLI launched in a terminal on this host, for that run
// only: Claude Code reads them from a 0600 `--mcp-config=<file>`, Codex from `-c mcp_servers.*`
// overrides. A server with saved values goes through `quirky mcp connect`, so no header or env
// value lands in a config file, the command line or the terminal's environment.
import { createHash } from 'node:crypto'
import { chmod, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-environment'
import { mcpServerWorkspaceKeyOf } from '../../shared/mcp-servers/mcp-servers'
import { quoteStartupArg, tokenizeStartupCommand } from '../../shared/tui-agent-startup-shell'
import type { TuiAgent } from '../../shared/tui-agent'
import { prependQuirkyCliDirToChildPath } from '../cli/quirky-cli-child-path'
import { agentOwnMcpServerNames } from './agent-mcp-config-read'
import { mcpServersForLaunch, type McpLaunchServer } from './mcp-host-list'
import { mcpHostListFolder } from './mcp-host-list-file'
import { durableWriteTempPath, renameDurable } from '../durable-file-write'

type DeliveredServer =
  | { name: string; url: string }
  | { name: string; command: string; args: string[]; env?: Record<string, string> }

type Adapter = {
  agent: 'claude' | 'codex'
  executable: RegExp
  args: (servers: readonly DeliveredServer[]) => Promise<string[] | null>
}

/** This app's CLI launcher and the user data it names this Quirky by; null when there is none. */
function quirkyCli(): { launcher: string; userDataPath: string } | null {
  if (!hasAppEnvironment()) {
    return null
  }
  const app = getAppEnvironment()
  const userDataPath = app.getPath('userData')
  const launcher = prependQuirkyCliDirToChildPath(
    {},
    { isPackaged: app.isPackaged(), userDataPath, resourcesPath: process.resourcesPath ?? null }
  )
  return launcher ? { launcher, userDataPath } : null
}

function shaped(
  server: McpLaunchServer,
  launch: { agent: string; worktreeId: string | null },
  cli: { launcher: string; userDataPath: string } | null
): DeliveredServer | null {
  if (!server.hasSecrets) {
    return 'url' in server
      ? { name: server.name, url: server.url }
      : { name: server.name, command: server.command, args: server.args }
  }
  if (!cli) {
    return null
  }
  return {
    name: server.name,
    command: cli.launcher,
    args: [
      'mcp',
      'connect',
      server.id,
      '--agent',
      launch.agent,
      ...(launch.worktreeId ? ['--workspace', launch.worktreeId] : ['--outside-workspace'])
    ],
    // Agents start MCP servers with a trimmed environment, so name this Quirky outright.
    env: { QUIRKY_USER_DATA_PATH: cli.userDataPath }
  }
}

async function claudeLaunchFile(servers: readonly DeliveredServer[]): Promise<string> {
  const mcpServers = Object.fromEntries(
    servers.map((server) => [
      server.name,
      'url' in server
        ? { type: 'http', url: server.url }
        : {
            type: 'stdio',
            command: server.command,
            args: server.args,
            ...(server.env ? { env: server.env } : {})
          }
    ])
  )
  const text = JSON.stringify({ mcpServers }, null, 2)
  const folder = launchFolder()
  await mkdir(folder, { recursive: true, mode: 0o700 })
  pruneOldLaunchFilesOnce(folder)
  // Named by content, so every launch with the same servers shares one file.
  const path = join(
    folder,
    `claude-${createHash('sha256').update(text).digest('hex').slice(0, 24)}.json`
  )
  const tmp = durableWriteTempPath(path)
  await writeFile(tmp, text, { mode: 0o600 })
  await chmod(tmp, 0o600)
  await renameDurable(tmp, path)
  return path
}

const launchFolder = (): string => join(mcpHostListFolder(), 'launch')

const LAUNCH_FILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
let pruned = false

/** Once per process, at its first launch with servers: drops launch files no launch rewrote in a week. */
function pruneOldLaunchFilesOnce(folder: string): void {
  if (pruned) {
    return
  }
  pruned = true
  void (async () => {
    const cutoff = Date.now() - LAUNCH_FILE_MAX_AGE_MS
    for (const name of await readdir(folder)) {
      const path = join(folder, name)
      const info = await stat(path).catch(() => null)
      if (info?.isFile() && info.mtimeMs < cutoff) {
        await rm(path, { force: true })
      }
    }
  })().catch(() => {})
}

const isTomlControl = (code: number): boolean => (code < 0x20 && code !== 0x09) || code === 0x7f

/** `value` as a TOML literal string, or null when it holds a quote or control character. */
function tomlLiteral(value: string): string | null {
  return value.includes("'") || [...value].some((char) => isTomlControl(char.charCodeAt(0)))
    ? null
    : `'${value}'`
}

const TOML_BARE_KEY = /^[A-Za-z0-9_-]+$/

function codexOverrides(server: DeliveredServer): string[] | null {
  const key = `mcp_servers.${server.name}`
  if ('url' in server) {
    const url = tomlLiteral(server.url)
    return url ? [`${key}.url=${url}`] : null
  }
  const command = tomlLiteral(server.command)
  const args = server.args.map(tomlLiteral)
  const env = Object.entries(server.env ?? {}).map(([name, value]) => [name, tomlLiteral(value)])
  if (
    !command ||
    args.some((arg) => arg === null) ||
    env.some(([name, value]) => value === null || !TOML_BARE_KEY.test(name!))
  ) {
    return null
  }
  return [
    `${key}.command=${command}`,
    `${key}.args=[${args.join(',')}]`,
    ...(env.length > 0
      ? [`${key}.env={${env.map(([name, value]) => `${name}=${value}`).join(',')}}`]
      : [])
  ]
}

const ADAPTERS: Record<'claude' | 'codex', Adapter> = {
  claude: {
    agent: 'claude',
    executable: /^claude$/,
    // One token: --mcp-config takes every value after it.
    args: async (servers) => [`--mcp-config=${await claudeLaunchFile(servers)}`]
  },
  codex: {
    agent: 'codex',
    executable: /^codex$/,
    args: async (servers) => {
      const args: string[] = []
      for (const server of servers) {
        const overrides = codexOverrides(server)
        if (!overrides) {
          console.warn(
            `[mcp-servers] ${server.name} can’t be passed to Codex; its session starts without it`
          )
          continue
        }
        for (const override of overrides) {
          args.push('-c', override)
        }
      }
      return args.length > 0 ? args : null
    }
  }
}

export type AgentMcpLaunchInput = {
  agent: TuiAgent | undefined
  command: string | undefined
  /** The pane's worktree id (`folder:<id>` for a folder workspace); undefined for none. */
  worktreeId: string | undefined
  /** SSH panes run on another machine, whose agents this host's list doesn't reach. */
  connectionId: string | undefined
}

/**
 * The launch command with the host's servers for this agent and workspace added right after the
 * agent's executable; the command unchanged when the list is empty or the command isn't a plain
 * `claude …` / `codex …` line. Null (synchronously) when the agent takes no servers here, so an
 * unaffected spawn gains no await tick. Never rejects: a failure only costs the session its servers.
 */
export function planAgentMcpLaunch(input: AgentMcpLaunchInput): Promise<string> | null {
  const { agent, command } = input
  if (!command || input.connectionId || (agent !== 'claude' && agent !== 'codex')) {
    return null
  }
  return withAgentMcpServers(agent, command, input.worktreeId ?? null)
}

async function withAgentMcpServers(
  agent: 'claude' | 'codex',
  command: string,
  worktreeId: string | null
): Promise<string> {
  try {
    const adapter = ADAPTERS[agent]
    const parsed = tokenizeStartupCommand(command, 'posix')
    const executableSpan = parsed.ok ? parsed.spans[0] : undefined
    if (
      !parsed.ok ||
      !executableSpan ||
      executableSpan.divergesFromShell ||
      !adapter.executable.test(basename(parsed.tokens[0] ?? ''))
    ) {
      return command
    }
    const workspaceKey = worktreeId ? mcpServerWorkspaceKeyOf(worktreeId) : null
    const listed = await mcpServersForLaunch(agent, workspaceKey)
    if (listed.length === 0) {
      return command
    }
    // A server the agent's own config already names keeps the agent's definition.
    const own = await agentOwnMcpServerNames(agent)
    const cli = listed.some((server) => server.hasSecrets) ? quirkyCli() : null
    const servers = listed.flatMap((server) => {
      if (own.has(server.name)) {
        return []
      }
      const one = shaped(server, { agent, worktreeId }, cli)
      return one ? [one] : []
    })
    if (servers.length === 0) {
      return command
    }
    const args = await adapter.args(servers)
    if (!args) {
      return command
    }
    const inserted = args.map((arg) => quoteStartupArg(arg, 'posix')).join(' ')
    return `${command.slice(0, executableSpan.end)} ${inserted}${command.slice(executableSpan.end)}`
  } catch (error) {
    console.warn('[mcp-servers] could not add the host’s MCP servers to this launch', error)
    return command
  }
}
