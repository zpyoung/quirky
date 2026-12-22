import type { AgentLaunchTarget } from '../../shared/agent-launch-intent'
import type { AgentLaunchWireParams } from '../../shared/rpc-contract/agent-launch-params'
import { isTuiAgent } from '../../shared/tui-agent-config'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { resolveChatLaunchAgent } from '../runtime/rpc/methods/agent-launch-chat-engine'
import { resolveUnlaunchedIntent } from '../runtime/rpc/methods/agent-launch-intent-resolution'
import type { EarlyAgentLaunchTab } from '../runtime/rpc/methods/agent-launch-tab-publication'
import type { ExecutableAgentLaunchIntent } from './agent-launch-execution'
import { pluginAgentChatOnlyError } from './agent-launch-terminal-agent'

/**
 * `resolveUnlaunchedIntent` for any structured agent: a terminal agent resolves as it always has,
 * and a plugin agent resolves to a chat, with none of the terminal checks. Creates nothing.
 */
export async function resolveUnlaunchedAgentIntent(
  wire: AgentLaunchWireParams,
  runtime: QuirkyRuntimeService,
  early: EarlyAgentLaunchTab | null
): Promise<ExecutableAgentLaunchIntent> {
  const params = resolveChatLaunchAgent(wire, runtime)
  const { agent } = params
  if (isTuiAgent(agent)) {
    return resolveUnlaunchedIntent({ ...params, agent }, runtime, early)
  }
  if (params.reuseTerminal) {
    throw pluginAgentChatOnlyError()
  }
  return {
    agent,
    target: await chatTarget(params.target, runtime),
    surface: 'chat',
    ...(params.prompt ? { prompt: params.prompt } : {}),
    ...(params.sessionOptions ? { sessionOptions: params.sessionOptions } : {}),
    ...(params.agentArgs !== undefined ? { agentArgs: params.agentArgs } : {}),
    ...(params.cwd ? { cwd: params.cwd } : {}),
    ...(params.launchSource ? { launchSource: params.launchSource } : {}),
    ...(params.paneKey ? { paneKey: params.paneKey } : {}),
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    ...(params.accountEnv ? { accountEnv: params.accountEnv } : {})
  }
}

async function chatTarget(
  target: AgentLaunchWireParams['target'],
  runtime: Pick<QuirkyRuntimeService, 'showTerminalWorkspaceLaunchScope'>
): Promise<AgentLaunchTarget> {
  if (target.kind !== 'existing') {
    return { kind: target.kind, create: { ...target.create } }
  }
  const workspace = await runtime.showTerminalWorkspaceLaunchScope(target.worktree)
  return {
    kind: 'existing',
    worktree: workspace.id,
    workspacePath: workspace.path,
    connectionId: workspace.connectionId
  }
}
