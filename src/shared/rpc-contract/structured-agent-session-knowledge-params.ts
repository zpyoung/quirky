// `agentSession.knowledge` reads what a chat's project has learned, `agentSession.knowledgeChange`
// is a person's say in it.

import { z } from 'zod'
import { knowledgeChangeSchema, knowledgeIdSchema } from '../project-knowledge/project-knowledge'
import { Identifier } from './structured-agent-session-params'

export const AGENT_SESSION_KNOWLEDGE_METHOD = 'agentSession.knowledge' as const
export const AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD = 'agentSession.knowledgeChange' as const

/** `historyOf` also brings the past of that entry. */
export const AgentSessionKnowledgeParams = z
  .object({
    sessionId: Identifier('Invalid session id'),
    historyOf: knowledgeIdSchema.optional()
  })
  .strict()

export const AgentSessionKnowledgeChangeParams = z
  .object({ sessionId: Identifier('Invalid session id'), change: knowledgeChangeSchema })
  .strict()
