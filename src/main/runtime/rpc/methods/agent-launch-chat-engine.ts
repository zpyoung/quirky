import type { AgentLaunchWireParams } from '../../../../shared/rpc-contract/agent-launch-params'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { resolveNewChatEngine, isChatProviderAgent } from '../../../../shared/chat-provider'
import { isStructuredAgentSessionIdFor } from '../../../../shared/structured-agent-session-create'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { isPluginAgentId } from '../../../../shared/plugins/plugin-agent-id'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import { registeredStructuredAgents } from '../../../agent-launch/agent-launch-mode'
import {
  pluginAgentChatOnlyError,
  requireTerminalLaunchAgent
} from '../../../agent-launch/agent-launch-terminal-agent'
import { AgentLaunchSurfaceUnavailableError } from '../../../agent-launch/agent-launch-surface-refusal'
import type { RuntimeStore } from '../../runtime-store-contract'

/**
 * Gives a `chat` launch the engine its host picks for it, so everything below this call works with
 * an engine and `surface: 'chat'` and never sees the provider name. A launch that already names an
 * agent is returned as is. The model saved beside New chats start on seeds the session unless the
 * launch names its own, so an engine-less chat starts where the user said new chats start.
 *
 * @throws AgentLaunchSurfaceUnavailableError when this host has no engine that can run a chat.
 * @throws OrchestrationError `plugin_agent_chat_only` for a plugin agent asked for as a terminal.
 */
export function resolveChatLaunchAgent<T extends AgentLaunchWireParams>(
  params: T,
  runtime: { requireStore(): Pick<RuntimeStore, 'getSettings'> }
): Omit<T, 'agent'> & { agent: StructuredAgentId } {
  if (!isChatProviderAgent(params.agent)) {
    if (isPluginAgentId(params.agent) && params.surface !== 'chat') {
      throw pluginAgentChatOnlyError()
    }
    return { ...params, agent: params.agent }
  }
  const { engine, model } = resolveHostChatStart(runtime)
  if (params.sessionId && !isStructuredAgentSessionIdFor(engine, params.sessionId)) {
    throw new Error('Launch session id must be named for its agent')
  }
  const seedsModel = model !== undefined && !params.sessionOptions?.model
  return {
    ...params,
    agent: engine,
    surface: 'chat',
    ...(seedsModel ? { sessionOptions: { ...params.sessionOptions, model } } : {})
  }
}

/** `resolveChatLaunchAgent` for a path that can also run a terminal, which a plugin agent can't. */
export function resolveChatLaunchEngine<T extends AgentLaunchWireParams>(
  params: T,
  runtime: { requireStore(): Pick<RuntimeStore, 'getSettings'> }
): Omit<T, 'agent'> & { agent: TuiAgent } {
  const resolved = resolveChatLaunchAgent(params, runtime)
  return { ...resolved, agent: requireTerminalLaunchAgent(resolved.agent) }
}

/**
 * The engine a chat with none named starts on, from this host's own settings and registrations,
 * plus the model saved beside it when that engine is the one the user saved.
 *
 * @throws AgentLaunchSurfaceUnavailableError when this host has no engine that can run a chat.
 */
export function resolveHostChatStart(runtime: {
  requireStore(): Pick<RuntimeStore, 'getSettings'>
}): {
  engine: StructuredAgentId
  model?: string
} {
  const resolved = resolveNewChatEngine({
    settings: readChatEngineSettings(runtime),
    available: registeredStructuredAgents()
  })
  if (
    resolved.engine === null ||
    !(isTuiAgent(resolved.engine) || isPluginAgentId(resolved.engine))
  ) {
    throw new AgentLaunchSurfaceUnavailableError('No chat engine is available on this host.')
  }
  return { engine: resolved.engine, ...(resolved.model ? { model: resolved.model } : {}) }
}

function readChatEngineSettings(runtime: {
  requireStore(): Pick<RuntimeStore, 'getSettings'>
}): Parameters<typeof resolveNewChatEngine>[0]['settings'] {
  try {
    return runtime.requireStore().getSettings() ?? {}
  } catch (error) {
    console.warn('[agent-launch] could not read chat engine settings', error)
    return {}
  }
}
