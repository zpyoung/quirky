// `agentSession.freshStartPreview` and `agentSession.freshStart`: go on with a stalled chat's request
// in a new chat, on the host that owns the chat and its files.

import { randomUUID } from 'node:crypto'
import {
  AGENT_SESSION_FRESH_START_METHOD,
  AGENT_SESSION_FRESH_START_PREVIEW_METHOD,
  AgentSessionFreshStartParams,
  AgentSessionFreshStartPreviewParams
} from '../../../../shared/rpc-contract/structured-agent-session-fresh-start-params'
import { createStructuredAgentSessionId } from '../../../../shared/structured-agent-session-create'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import { askedIn } from '../../../native-chat/fresh-start/fresh-start-handoff'
import type {
  FreshStartCaller,
  FreshStartPorts
} from '../../../native-chat/fresh-start/fresh-start-host'
import { defineMethod, type RpcContext } from '../core'
import { comesFromAgent } from '../local-person-guard'
import { createForkedChat } from './structured-agent-session-fork-create'
import { forkOpeningItem } from './structured-agent-session-fork-seed'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'

/** An agent that could start its own work over would get past what stops it. A command line counts as
 *  a person's only through the public contract, where the call has asked to be confirmed. */
function calledBy(ctx: RpcContext): FreshStartCaller {
  const { caller, publicCaller } = ctx
  const isPersonsClient =
    caller?.kind === 'desktop' ||
    caller?.kind === 'paired-device' ||
    (caller?.kind === 'local-cli' && publicCaller !== undefined)
  return {
    person:
      isPersonsClient &&
      publicCaller?.kind !== 'agent-session' &&
      publicCaller?.kind !== 'brain' &&
      !comesFromAgent(ctx)
  }
}

function portsOf(host: StructuredAgentSessionHost, ctx: RpcContext): FreshStartPorts {
  const { store, logger } = host.deps
  return {
    newSessionId: ({ provider }) => createStructuredAgentSessionId(provider, randomUUID),
    create: async ({ sessionId, record, messageId, text, approval }) => {
      await createForkedChat(host, ctx, {
        sessionId,
        record,
        openingItems: [
          forkOpeningItem(record, undefined, { freshStart: true, asked: askedIn(approval) })
        ],
        firstMessage: {
          clientMessageId: messageId,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
        },
        seed: { accountHome: record.accountHome }
      })
      if (record.conversationName) {
        await store.setConversationName(sessionId, record.conversationName).catch((error) =>
          logger.warn('naming a chat that was started fresh failed', {
            scope: 'fresh-start',
            sessionId,
            error
          })
        )
      }
    }
  }
}

export const STRUCTURED_AGENT_SESSION_FRESH_START_METHODS = [
  defineMethod({
    name: AGENT_SESSION_FRESH_START_PREVIEW_METHOD,
    permission: 'workspace',
    params: AgentSessionFreshStartPreviewParams,
    handler: async ({ sessionId }, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      return host.freshStarts.preview(sessionId, calledBy(ctx))
    }
  }),
  defineMethod({
    name: AGENT_SESSION_FRESH_START_METHOD,
    permission: 'workspace',
    params: AgentSessionFreshStartParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledStructuredHost(ctx, params.envelope.sessionId)
      return host.freshStarts.start(params, calledBy(ctx), portsOf(host, ctx))
    }
  })
] as const
