import type {
  ChatContextChange,
  ChatContextChangeResult,
  ChatContextInspection,
  ChatContextRefusal
} from '../../../../../shared/chat-context/chat-context'
import {
  AGENT_SESSION_CONTEXT_CHANGE_METHOD,
  AGENT_SESSION_CONTEXT_METHOD
} from '../../../../../shared/rpc-contract/structured-agent-session-context-params'
import { useChatInspection, type ChatInspection, type InspectedChat } from './use-chat-inspection'

export type ChatContextProblem = ChatContextRefusal | 'not-reached'

type Controller = ChatInspection<ChatContextInspection, ChatContextChange, ChatContextRefusal>
export type ChatContextController = Omit<Controller, 'inspection'> & {
  context: ChatContextInspection | null
}

const METHODS = {
  read: AGENT_SESSION_CONTEXT_METHOD,
  change: AGENT_SESSION_CONTEXT_CHANGE_METHOD,
  outcome: (answer: ChatContextChangeResult) =>
    answer.ok ? { ok: true as const, inspection: answer.context } : answer
}

/** A chat's pinned context as its host has it. */
export function useChatContext(chat: InspectedChat): ChatContextController {
  const { inspection, ...rest } = useChatInspection<
    ChatContextInspection,
    ChatContextChange,
    ChatContextChangeResult,
    ChatContextRefusal
  >(chat, METHODS)
  return { context: inspection, ...rest }
}
