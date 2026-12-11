// Hands the host's MCP servers to an agent CLI launched in a terminal on this host, for that run
// only: Claude Code reads them from a 0600 `--mcp-config=<file>`, Codex from `-c mcp_servers.*`
// overrides. A server with saved values goes through `quirky mcp connect`, so no header or env
// value lands in a config file, the command line or the terminal's environment.
import { createHash } from 'node:crypto'
import { chmod, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { quoteStartupArg, tokenizeStartupCommand } from '../../shared/tui-agent-startup-shell'
import type { TuiAgent } from '../../shared/tui-agent'
import { mcpHostListFolder } from './mcp-host-list-file'
import { durableWriteTempPath, renameDurable } from '../durable-file-write'
import {
  claudeMcpServers,
  codexMcpConfigArgs,
  readDeliveredMcpServers,
  type DeliveredMcpServer
} from './mcp-launch-servers'

type Adapter = {
  executable: RegExp
  args: (servers: readonly DeliveredMcpServer[]) => Promise<string[]> | string[]
}

async function claudeLaunchFile(servers: readonly DeliveredMcpServer[]): Promise<string> {
  const mcpServers = claudeMcpServers(servers)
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
const CLAUDE_MANAGED_MCP_CONFIG = '/Library/Application Support/ClaudeCode/managed-mcp.json'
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

async function claudeHasManagedMcpConfig(): Promise<boolean> {
  try {
    return (await stat(CLAUDE_MANAGED_MCP_CONFIG)).isFile()
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

const ADAPTERS: Record<'claude' | 'codex', Adapter> = {
  claude: {
    executable: /^claude$/,
    // One token: --mcp-config takes every value after it.
    args: async (servers) => [`--mcp-config=${await claudeLaunchFile(servers)}`]
  },
  codex: {
    executable: /^codex$/,
    args: codexMcpConfigArgs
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
    const servers = await readDeliveredMcpServers({ agent, worktreeId })
    if (servers.length === 0) {
      return command
    }
    // Claude exits on --mcp-config when an exclusive managed MCP file is deployed.
    if (agent === 'claude' && (await claudeHasManagedMcpConfig())) {
      return command
    }
    const args = await adapter.args(servers)
    if (args.length === 0) {
      return command
    }
    const inserted = args.map((arg) => quoteStartupArg(arg, 'posix')).join(' ')
    return `${command.slice(0, executableSpan.end)} ${inserted}${command.slice(executableSpan.end)}`
  } catch (error) {
    console.warn('[mcp-servers] could not add the host’s MCP servers to this launch', error)
    return command
  }
}
