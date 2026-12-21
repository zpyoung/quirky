import { chatIdentityLabel, isChatProviderAgent } from '../../../src/shared/chat-provider'
import { mobilePluginAgentName } from '../session/mobile-host-agent-directory'

type ChatIdentitySource = {
  chatProvider?: true
  /** A worktree row's `agentType`, which a host that read the chat identity capability sets to `chat`. */
  agentType?: string | null
  /** A session tab's engine. */
  agent?: string
  engine?: string
  model?: string
}

export type MobileChatIdentity = { engine: string | null; model?: string }

/** The Chat a row or tab shows, or null for a terminal agent. Every writer keeps the engine in
 *  `agentType` or `agent`; only an opted-in `worktree.ps` row moves it to `engine`. */
export function mobileChatIdentityOf(source: ChatIdentitySource): MobileChatIdentity | null {
  const isChat = source.chatProvider === true || isChatProviderAgent(source.agentType)
  if (!isChat) {
    return null
  }
  const named = source.engine ?? source.agent
  const fallback = isChatProviderAgent(source.agentType) ? undefined : source.agentType
  const engine = named ?? fallback ?? null
  return { engine, ...(source.model ? { model: source.model } : {}) }
}

/** Spoken and written form of a chat identity; a chat whose engine is unknown reads as plain Chat. */
export function mobileChatIdentityText(
  identity: MobileChatIdentity,
  pluginName?: string | null
): string {
  const { engine, model } = identity
  return engine
    ? chatIdentityLabel({
        engine: pluginName ?? mobilePluginAgentName(engine) ?? engine,
        model
      })
    : 'Chat'
}
