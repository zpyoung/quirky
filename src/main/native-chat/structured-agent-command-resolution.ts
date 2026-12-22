import { delimiter, isAbsolute, resolve as resolvePath } from 'node:path'
import type { GlobalSettings } from '../../shared/global-settings-types'
import type { TuiAgent } from '../../shared/tui-agent'
import type { StructuredAgentId } from '../../shared/agent-session-provider-handle'
import { isTuiAgent } from '../../shared/tui-agent-config'
import {
  resolveCliCommand,
  resolveExecutableCommand
} from '../../shared/node-cli-command-resolution'
import {
  hasExplicitTuiLaunchCommand,
  structuredAgentCommandToken
} from '../../shared/tui-agent-launch-command-override'
import {
  AgentSessionPreSpawnError,
  isAgentSessionPreSpawnError
} from './agent-session-wire/structured-agent-session-adapter'
import {
  isManagedAgentCli,
  orUseManagedAgentCopy
} from '../managed-agent-cli/managed-agent-cli-registry'

export type StructuredAgentCommandSettings = Partial<
  Pick<GlobalSettings, 'agentCmdOverrides' | 'agentDefaultEnv'>
>
type CommandSettings = StructuredAgentCommandSettings
type CommandOptions = NonNullable<Parameters<typeof resolveExecutableCommand>[1]>

function resolveOverride(
  agent: TuiAgent,
  settings: CommandSettings | null | undefined,
  options: CommandOptions
) {
  const token = structuredAgentCommandToken(settings?.agentCmdOverrides?.[agent] ?? '')
  const overlay = settings?.agentDefaultEnv?.[agent]
  return token
    ? resolveExecutableCommand(token, {
        ...options,
        pathEnv: options.pathEnv ?? overlay?.PATH
      })
    : null
}

/** Re-read the existing setting for every session acquisition and catalog probe. A set Command
 *  that names no runnable program refuses the start rather than quietly running the stock CLI.
 *  Without one, `stock` names the agent's own binary (the agent id by default). */
export function resolveStructuredAgentCommand(
  agent: StructuredAgentId,
  settings: CommandSettings,
  options: CommandOptions = {},
  stock: { command?: string; resolve?: typeof resolveCliCommand } = {}
): string {
  // A plugin's agent has no Command setting: a full path is the program its approval named.
  if (!isTuiAgent(agent) && stock.command && isAbsolute(stock.command)) {
    return stock.command
  }
  if (!isTuiAgent(agent) || !hasExplicitTuiLaunchCommand(settings, agent)) {
    const resolved = (stock.resolve ?? resolveCliCommand)(stock.command ?? agent, options)
    // The user's own install wins; Quirky's copy serves hosts that have none.
    return isTuiAgent(agent) && isManagedAgentCli(agent) && !stock.command
      ? orUseManagedAgentCopy(agent, resolved)
      : resolved
  }
  const command = resolveOverride(agent, settings, options)
  if (!command) {
    // The value stays out of the message: a saved command line can carry a secret.
    throw new AgentSessionPreSpawnError(`the ${agent} Command setting is not a runnable program`, {
      reason: 'agentCommandNotRunnable'
    })
  }
  return command
}

/** What a lookup searched: the env whose PATH it used, and the directory its program starts in. */
export type ProgramSearch<T> = {
  env: (resolved: T) => NodeJS.ProcessEnv | undefined
  /** Quirky's own working directory when absent. */
  cwd?: () => Promise<string> | string
}

/** Whether a lookup found nothing. A bare name back may still be in a relative PATH entry (a
 *  workspace `bin`), which the spawn searches from its own directory and the lookup did not. */
async function foundNothing<T extends { command: string }>(
  resolved: T,
  search: ProgramSearch<T>
): Promise<boolean> {
  if (isAbsolute(resolved.command) || resolved.command.includes('/')) {
    return false
  }
  const env = search.env(resolved)
  const relative = (env?.PATH ?? '')
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry && !isAbsolute(entry))
  if (relative.length === 0) {
    return true
  }
  const from = (await search.cwd?.()) ?? process.cwd()
  const found = resolveCliCommand(resolved.command, {
    pathEnv: relative.map((entry) => resolvePath(from, entry)).join(delimiter),
    homePath: env?.HOME
  })
  return !isAbsolute(found)
}

/** Resolves a launch's program from the shell snapshot. When nothing is found there (see
 *  `foundNothing`, or a Command setting naming no program), waits for a reread that started after
 *  this lookup did and resolves once more, so an agent installed before it starts. A found
 *  program never waits. */
export async function resolveAgainAfterRefreshOnMissingProgram<T extends { command: string }>(
  resolve: () => Promise<T>,
  refreshAfterMiss: ((askedAt: number) => Promise<void>) | undefined,
  search: ProgramSearch<T>
): Promise<T> {
  if (!refreshAfterMiss) {
    return resolve()
  }
  const askedAt = Date.now()
  try {
    const resolved = await resolve()
    if (!(await foundNothing(resolved, search))) {
      return resolved
    }
  } catch (error) {
    if (!isAgentSessionPreSpawnError(error) || error.reason !== 'agentCommandNotRunnable') {
      throw error
    }
  }
  await refreshAfterMiss(askedAt)
  return resolve()
}
