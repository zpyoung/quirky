import type { StructuredAgentId } from './agent-session-provider-handle'
import { formatAgentTypeLabel } from './agent-type-label'
import type { GlobalSettings } from './global-settings-types'

/** The provider name of a structured chat. Never a `TuiAgent`: an agent row always opens a terminal. */
export const CHAT_PROVIDER_ID = 'chat' as const
export type ChatProviderId = typeof CHAT_PROVIDER_ID

export type ChatIdentity = {
  provider: ChatProviderId
  /** The agent that actually runs the chat; session records and the journal keep naming it. */
  engine: StructuredAgentId
  model?: string
}

export function chatIdentity(engine: StructuredAgentId, model?: string): ChatIdentity {
  return { provider: CHAT_PROVIDER_ID, engine, ...(model ? { model } : {}) }
}

/**
 * The only producer of the "Chat · …" string, so every surface words a chat the same way. A caller
 * that knows the model's catalog display name passes it as `modelLabel`; the raw model id is the
 * fallback. `engineName`, such as a plugin agent's own name, is shown as written.
 */
export function chatIdentityLabel(
  identity: Pick<ChatIdentity, 'engine' | 'model'>,
  modelLabel?: string,
  engineName?: string | null
): string {
  const engine = engineName ?? formatAgentTypeLabel(identity.engine)
  const model = modelLabel || identity.model
  return model ? `Chat · ${engine} ${model}` : `Chat · ${engine}`
}

export function isChatProviderAgent(value: unknown): value is ChatProviderId {
  return value === CHAT_PROVIDER_ID
}

/**
 * The engine and model a new chat starts on: the caller's explicit pick, else the user's New chats
 * start on, else the first runnable engine the user hasn't switched off. `{ engine: null }` means
 * no engine can run a chat here.
 */
export function resolveNewChatEngine(args: {
  requested?: StructuredAgentId
  settings: Pick<GlobalSettings, 'newChatEngine' | 'nativeChatProviders'>
  available: readonly StructuredAgentId[]
}): { engine: StructuredAgentId; model?: string } | { engine: null } {
  const { requested, settings, available } = args
  if (requested !== undefined && available.includes(requested)) {
    return { engine: requested }
  }
  const preferred = settings.newChatEngine
  if (preferred && available.includes(preferred.agent)) {
    return { engine: preferred.agent, ...(preferred.model ? { model: preferred.model } : {}) }
  }
  const providers: Partial<Record<string, boolean>> = settings.nativeChatProviders ?? {}
  const first = available.find((engine) => providers[engine] !== false)
  return first === undefined ? { engine: null } : { engine: first }
}
