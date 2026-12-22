import { createContext, useContext, useSyncExternalStore } from 'react'
import type {
  ChatViewAgentData,
  ChatViewSubagent,
  useChatItems,
  useChatOptions,
  useChatRequests,
  useChatSend,
  useChatTurn
} from '../../../../packages/plugin-sdk/chat-view'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import type { ChatViewKitSession } from './use-chat-view-kit-session'

export type ChatViewKitState = {
  items: ReturnType<typeof useChatItems>
  turn: ReturnType<typeof useChatTurn>
  send: ReturnType<typeof useChatSend>
  requests: ReturnType<typeof useChatRequests>
  options: ReturnType<typeof useChatOptions>
  subagents: readonly ChatViewSubagent[]
  agentData: readonly ChatViewAgentData[]
  chat: { sessionId: string; target: RuntimeClientTarget }
  /** What the pieces draw from; it changes with every frame. */
  session: ChatViewKitSession
}

export type ChatViewKitStore = {
  get(): ChatViewKitState
  set(next: ChatViewKitState): void
  subscribe(listener: () => void): () => void
}

/** The chat's state outside React, so a hook redraws its caller only when its own slice changes. */
export function createChatViewKitStore(initial: ChatViewKitState): ChatViewKitStore {
  let state = initial
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    set(next) {
      state = next
      listeners.forEach((listener) => listener())
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
}

export const ChatViewKitContext = createContext<ChatViewKitStore | null>(null)

export function useChatViewKitSlice<K extends keyof ChatViewKitState>(
  slice: K
): ChatViewKitState[K] {
  const store = useContext(ChatViewKitContext)
  if (!store) {
    throw new Error('chat_view_kit_outside_view')
  }
  return useSyncExternalStore(store.subscribe, () => store.get()[slice])
}
