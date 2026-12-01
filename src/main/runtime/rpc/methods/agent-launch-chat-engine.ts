import type { AgentLaunchWireParams } from '../../../../shared/rpc-contract/agent-launch-params'
import type { TuiAgent } from '../../../../shared/tui-agent'
import { resolveNewChatEngine, isChatProviderAgent } from '../../../../shared/chat-provider'
import { isStructuredAgentSessionIdFor } from '../../../../shared/structured-agent-session-create'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { REGISTERED_STRUCTURED_AGENTS } from '../../../agent-launch/agent-launch-mode'
import { AgentLaunchSurfaceUnavailableError } from '../../../agent-launch/agent-launch-surface-refusal'
import type { RuntimeStore } from '../../runtime-store-contract'

/**
 * Gives a `chat` launch the engine its host picks for it, so everything below this call works with
 * an engine and `surface: 'chat'` and never sees the provider name. A launch that already names an
 * agent is returned as is. The model saved beside New chats start on seeds the session unless the
 * launch names its own, so an engine-less chat starts where the user said new chats start.
 *
 * @throws AgentLaunchSurfaceUnavailableError when this host has no engine that can run a chat.
 */
export function resolveChatLaunchEngine<T extends AgentLaunchWireParams>(
  params: T,
  runtime: { requireStore(): Pick<RuntimeStore, 'getSettings'> }
): Omit<T, 'agent'> & { agent: TuiAgent } {
  if (!isChatProviderAgent(params.agent)) {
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

/**
 * The engine a chat with none named starts on, from this host's own settings and registrations,
 * plus the model saved beside it when that engine is the one the user saved.
 *
 * @throws AgentLaunchSurfaceUnavailableError when this host has no engine that can run a chat.
 */
export function resolveHostChatStart(runtime: {
  requireStore(): Pick<RuntimeStore, 'getSettings'>
}): {
  engine: TuiAgent
  model?: string
} {
  const resolved = resolveNewChatEngine({
    settings: readChatEngineSettings(runtime),
    available: REGISTERED_STRUCTURED_AGENTS
  })
  if (resolved.engine === null || !isTuiAgent(resolved.engine)) {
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
