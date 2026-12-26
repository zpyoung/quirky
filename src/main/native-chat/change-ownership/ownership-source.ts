// The Ownership plugin as a chat sees it: granted right now, or the reason it isn't. The plugin keeps
// the owners, their rules and their decisions; nothing here decides about any of them.

import type { HarnessChat } from '../../pi/harness-bridge/chat-capabilities'
import type {
  ChatPluginAnswer,
  MissingChatPlugin
} from '../../pi/harness-bridge/chat-plugin-answer'

/** What a chat reads, and starts no question with. */
export const OWNERSHIP_READS = ['ownership_targets', 'ownership_status'] as const
export const OWNERSHIP_ACTIONS = [
  ...OWNERSHIP_READS,
  'ownership_plan',
  'ownership_check',
  'ownership_consult'
] as const
export type OwnershipAction = (typeof OWNERSHIP_ACTIONS)[number]

export type OwnershipPlugin = {
  pluginKey: string
  /** Another one after any change of the plugin, its grants or its approval. */
  generation: string
  projectKey: string
}

export type OwnershipSource = {
  /** Starts no plugin. */
  standing(
    chat: HarnessChat
  ): Promise<
    | { status: 'ready'; plugin: OwnershipPlugin }
    | { status: 'unavailable'; reason: MissingChatPlugin }
  >
  call(
    chat: HarnessChat,
    plugin: OwnershipPlugin,
    action: OwnershipAction,
    input: Record<string, unknown>
  ): Promise<ChatPluginAnswer>
}
