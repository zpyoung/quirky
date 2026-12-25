// What a chat's project has learned, for the people who decide about it on a computer or a phone. An
// agent proposes through its own chat's module, so none can read another project's here.

import {
  AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD,
  AGENT_SESSION_KNOWLEDGE_METHOD,
  AgentSessionKnowledgeChangeParams,
  AgentSessionKnowledgeParams
} from '../../../../shared/rpc-contract/structured-agent-session-knowledge-params'
import { defineMethod, type RpcContext } from '../core'
import {
  hasRuntimePairedProvenance,
  hasUserTransportProvenance
} from '../user-transport-provenance'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

/** A window of Quirky, here or paired, or a phone. An agent's shell can reach neither. */
function requirePerson({ publicCaller, caller, clientKind }: RpcContext): void {
  const person =
    hasUserTransportProvenance(caller, clientKind) || hasRuntimePairedProvenance(caller, clientKind)
  if (publicCaller !== undefined || !person) {
    throw Object.assign(
      new Error('Only you can read or change what a project has learned, from Quirky itself.'),
      { code: 'forbidden' }
    )
  }
}

export const STRUCTURED_AGENT_SESSION_KNOWLEDGE_METHODS = [
  defineMethod({
    name: AGENT_SESSION_KNOWLEDGE_METHOD,
    permission: 'workspace',
    params: AgentSessionKnowledgeParams,
    handler: async ({ sessionId, historyOf }, ctx) => {
      requirePerson(ctx)
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      return host.projectKnowledge.read(sessionId, historyOf)
    }
  }),
  defineMethod({
    name: AGENT_SESSION_KNOWLEDGE_CHANGE_METHOD,
    permission: 'workspace',
    params: AgentSessionKnowledgeChangeParams,
    handler: async ({ sessionId, change }, ctx) => {
      requirePerson(ctx)
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      return host.projectKnowledge.change(sessionId, change)
    }
  })
] as const
