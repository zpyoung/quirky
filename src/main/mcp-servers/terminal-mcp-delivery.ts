// Hands the host's MCP servers to the launched CLI, without giving it the host's saved values.
import { createHash } from 'node:crypto'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { quoteStartupArg, tokenizeStartupCommand } from '../../shared/tui-agent-startup-shell'
import type { TuiAgent } from '../../shared/tui-agent'
import { mcpHostListFolder } from './mcp-host-list-file'
import { durableWriteTempPath, writeFileDurable } from '../durable-file-write'
import { claudeHasManagedMcpConfig, mcpTerminalConfigPath } from './agent-mcp-config-read'
import type { McpTerminalDelivery } from './mcp-terminal-delivery-record'
import { claudeMcpServers, codexMcpConfigArgs, readDeliveredMcpServers } from './mcp-launch-servers'
import {
  probeMcpFileAgent,
  sessionMcpLaunchFile,
  type SessionMcpFileAgent
} from './session-mcp-launch-formats'

type FlagAgent = 'claude' | 'codex' | SessionMcpFileAgent

async function launchFile(agent: FlagAgent, text: string, extension: string): Promise<string> {
  const folder = launchFolder()
  await mkdir(folder, { recursive: true, mode: 0o700 })
  pruneOldLaunchFilesOnce(folder)
  // Named by content, so every launch with the same servers shares one file.
  const path = join(
    folder,
    `${agent}-${createHash('sha256').update(text).digest('hex').slice(0, 24)}.${extension}`
  )
  await writeFileDurable(durableWriteTempPath(path), path, text, 0o600)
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

function isFlagAgent(agent: TuiAgent | undefined): agent is FlagAgent {
  return (
    agent === 'claude' ||
    agent === 'codex' ||
    agent === 'copilot' ||
    agent === 'amp' ||
    agent === 'pi'
  )
}

export type AgentMcpLaunchInput = {
  agent: TuiAgent | undefined
  command: string | undefined
  /** The pane's worktree id (`folder:<id>` for a folder workspace); undefined for none. */
  worktreeId: string | undefined
  /** SSH panes run on another machine, whose agents this host's list doesn't reach. */
  connectionId: string | undefined
  env?: NodeJS.ProcessEnv
  cwd?: string
  envToDelete?: readonly string[]
  onTerminalDelivery?: (delivery: McpTerminalDelivery) => void
}

/**
 * The launch command with the host's servers for this agent and workspace added right after the
 * agent's executable; the command unchanged when the list is empty or the command is customized.
 * Null (synchronously) when the agent takes no servers here, so an
 * unaffected spawn gains no await tick. Never rejects: a failure only costs the session its servers.
 */
export function planAgentMcpLaunch(input: AgentMcpLaunchInput): Promise<string> | null {
  const { agent, command } = input
  if (!command || input.connectionId || !isFlagAgent(agent)) {
    return null
  }
  return withAgentMcpServers(agent, command, input)
}

async function withAgentMcpServers(
  agent: FlagAgent,
  command: string,
  input: AgentMcpLaunchInput
): Promise<string> {
  try {
    const parsed = tokenizeStartupCommand(command, 'posix')
    const executableSpan = parsed.ok ? parsed.spans[0] : undefined
    if (
      !parsed.ok ||
      !executableSpan ||
      executableSpan.divergesFromShell ||
      basename(parsed.tokens[0] ?? '') !== agent
    ) {
      return command
    }
    const env = { ...process.env, ...input.env }
    for (const key of input.envToDelete ?? []) {
      delete env[key]
    }
    if (agent === 'claude' && (await claudeHasManagedMcpConfig())) {
      return command
    }
    const userOwnsConfig = parsed.tokens.some((token) =>
      agent === 'claude'
        ? /^--(strict-)?mcp-config(?:=|$)/.test(token)
        : /^mcp_servers(?:[.\s=]|$)/.test(token)
    )
    let receipt: McpTerminalDelivery | undefined
    const observation =
      input.onTerminalDelivery && !userOwnsConfig && (agent === 'claude' || agent === 'codex')
        ? {
            agent,
            configPath: await mcpTerminalConfigPath(agent, env),
            report(fingerprint: string) {
              receipt = {
                agent,
                configPath: this.configPath,
                workspaceId: input.worktreeId ?? null,
                fingerprint
              }
            }
          }
        : undefined
    const servers = await readDeliveredMcpServers(
      {
        agent,
        worktreeId: input.worktreeId ?? null,
        env,
        cwd: input.cwd
      },
      observation
    )
    if (servers.length === 0) {
      if (receipt) {
        input.onTerminalDelivery?.(receipt)
      }
      return command
    }
    let args: string[]
    let executable = command.slice(0, executableSpan.end)
    if (agent === 'claude') {
      const file = await launchFile(
        agent,
        JSON.stringify({ mcpServers: claudeMcpServers(servers) }),
        'json'
      )
      args = [`--mcp-config=${file}`]
    } else if (agent === 'codex') {
      args = codexMcpConfigArgs(servers)
    } else {
      const flag = agent === 'copilot' ? '--additional-mcp-config' : '--mcp-config'
      if (
        agent === 'pi'
          ? parsed.tokens.includes('--no-extensions')
          : parsed.tokens.some((token) => token === flag || token.startsWith(`${flag}=`))
      ) {
        return command
      }
      const program = await probeMcpFileAgent(agent, parsed.tokens[0]!, env, input.cwd)
      if (!program) {
        return command
      }
      // Use the binary that answered the probe; a shell profile can change PATH before the launch.
      executable = quoteStartupArg(program, 'posix')
      const file = sessionMcpLaunchFile(agent, servers)
      args = file.args(await launchFile(agent, file.content, file.extension))
    }
    if (args.length === 0) {
      if (receipt) {
        input.onTerminalDelivery?.(receipt)
      }
      return command
    }
    const inserted = args.map((arg) => quoteStartupArg(arg, 'posix')).join(' ')
    if (receipt) {
      input.onTerminalDelivery?.(receipt)
    }
    return `${executable} ${inserted}${command.slice(executableSpan.end)}`
  } catch (error) {
    console.warn('[mcp-servers] could not add the host’s MCP servers to this launch', error)
    return command
  }
}
