import {
  launchAgentInNewTab,
  type AgentRelaunchRuntime,
  type RelaunchedAgentTab
} from './agent-session-relaunch'
import type { StoredLoop } from './loop-database'
import type { LoopDriverRuntime } from './loop-driver-types'

/** Launches through `createTerminal` with no `rendererBacked`, which the runtime builds as a background terminal. */
export function backgroundAgentLauncher(
  runtime: LoopDriverRuntime,
  env?: Record<string, string>
): AgentRelaunchRuntime['launchAgentTerminal'] {
  if (!('createTerminal' in runtime) || typeof runtime.createTerminal !== 'function') {
    return undefined
  }
  const create = runtime.createTerminal.bind(runtime)
  return (worktreeSelector, opts) => {
    const { model, optionValues, agentArgs } = opts.launchOverrides ?? {}
    return create(worktreeSelector, {
      startupAgent: opts.agent,
      ...(opts.title ? { title: opts.title } : {}),
      ...(agentArgs !== undefined ? { agentArgs } : {}),
      ...(model !== undefined || optionValues !== undefined
        ? {
            launchPreferences: {
              ...(model !== undefined ? { model } : {}),
              ...(optionValues !== undefined ? { optionValues } : {})
            }
          }
        : {}),
      ...(env ? { accountEnv: env } : {})
    })
  }
}

export type LaunchingLoop = Pick<
  StoredLoop,
  'worktreeId' | 'detached' | 'agent' | 'name' | 'launchOverrides'
>

/** Which of the two ways this loop's agents start in. */
export function agentLauncher(
  runtime: LoopDriverRuntime,
  { detached }: Pick<StoredLoop, 'detached'>
): AgentRelaunchRuntime['launchAgentTerminal'] {
  return detached ? backgroundAgentLauncher(runtime) : runtime.launchAgentTerminal?.bind(runtime)
}

export function launchOf(loop: LaunchingLoop) {
  return {
    worktreeId: loop.worktreeId,
    agent: loop.agent,
    title: loop.name,
    ...(loop.launchOverrides ? { launchOverrides: loop.launchOverrides } : {})
  }
}

/** Starts an agent for the loop beside the one it has, whose tab stays open. */
export function launchLoopAgent(
  runtime: LoopDriverRuntime,
  loop: LaunchingLoop
): Promise<RelaunchedAgentTab> {
  const launcher = {
    launchAgentTerminal: agentLauncher(runtime, loop),
    closeTerminalTab: runtime.closeTerminalTab?.bind(runtime)
  }
  return launchAgentInNewTab(launcher, launchOf(loop))
}
