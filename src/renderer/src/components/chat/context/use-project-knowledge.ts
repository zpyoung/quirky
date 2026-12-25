import type {
  KnowledgeChange,
  KnowledgeChangeResult,
  KnowledgeRefusal,
  ProjectKnowledgeInspection
} from '../../../../../shared/project-knowledge/project-knowledge'
import {
  AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD,
  AGENT_SESSION_KNOWLEDGE_METHOD
} from '../../../../../shared/rpc-contract/structured-agent-session-knowledge-params'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { useChatInspection, type ChatInspection } from './use-chat-inspection'

export type ProjectKnowledgeController = ChatInspection<
  ProjectKnowledgeInspection,
  KnowledgeChange,
  KnowledgeRefusal
>

const METHODS = {
  read: AGENT_SESSION_KNOWLEDGE_METHOD,
  change: AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD,
  outcome: (answer: KnowledgeChangeResult) =>
    answer.ok ? { ok: true as const, inspection: answer.knowledge } : answer
}

/** What the chat's project has learned, as its host has it, read again whenever `turn` changes. */
export function useProjectKnowledge(chat: {
  target: RuntimeClientTarget
  sessionId: string
  turn: string
}): ProjectKnowledgeController {
  return useChatInspection<
    ProjectKnowledgeInspection,
    KnowledgeChange,
    KnowledgeChangeResult,
    KnowledgeRefusal
  >(chat, METHODS)
}
