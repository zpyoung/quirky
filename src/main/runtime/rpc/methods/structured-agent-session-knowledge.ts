// What a chat's project has learned, for the people who decide about it on a computer or a phone. An
// agent proposes through its own chat's module, so none can read another project's here.

import { LedgerError } from '../../../../shared/ledger'
import {
  AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD,
  AGENT_SESSION_KNOWLEDGE_METHOD,
  AgentSessionKnowledgeChangeParams,
  AgentSessionKnowledgeParams
} from '../../../../shared/rpc-contract/structured-agent-session-knowledge-params'
import { defineMethod, type RpcContext } from '../core'
import { requireChatOwner } from './chat-owner-caller'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

/** For a person in a window of Quirky, here or paired, or on a phone; an agent's shell is neither. */
async function personsProjectKnowledge(ctx: RpcContext, sessionId: string) {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  if (ctx.publicCaller !== undefined) {
    throw new LedgerError('unauthorized', 'Only the owner can do this')
  }
  requireChatOwner(ctx)
  return host.projectKnowledge
}

export const STRUCTURED_AGENT_SESSION_KNOWLEDGE_METHODS = [
  defineMethod({
    name: AGENT_SESSION_KNOWLEDGE_METHOD,
    permission: 'workspace',
    params: AgentSessionKnowledgeParams,
    handler: async ({ sessionId, historyOf }, ctx) => {
      const knowledge = await personsProjectKnowledge(ctx, sessionId)
      return knowledge.read(sessionId, historyOf)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD,
    permission: 'workspace',
    params: AgentSessionKnowledgeChangeParams,
    handler: async ({ sessionId, change }, ctx) => {
      const knowledge = await personsProjectKnowledge(ctx, sessionId)
      return knowledge.change(sessionId, change)
    }
  })
] as const
