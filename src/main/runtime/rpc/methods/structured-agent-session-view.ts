// `agentSession.view.*`: what `quirky view` calls to show a visual in the caller's own chat. Each
// call writes or revises one `visual` journal item, so the desktop draws it as a chip in the turn.
// Additive: a host without these lacks the methods, and `quirky view` reads that as "this host
// doesn't support it" via `agent-session.v1-chat-methods.v1`.
//
// The caller is the session named by `QUIRKY_AGENT_SESSION_ID`, resolved at the dispatch entry
// (`orchestration-session-caller.ts`), so a request that names another session, comes from another
// host, or has no session at all is refused with `session-refused` before anything is written.
// Errors travel as `LedgerError`, the one error type the dispatcher forwards with an arbitrary
// code and details.
//
// `agentSession.view.reply` is the other side: the person's answer, from a client of the chat. An
// agent can never submit it, so it stays off the session-caller list, and it answers with a
// `ViewReplyResult` rather than an error, since every device needs the outcome.

import {
  AgentSessionViewCloseParams,
  AgentSessionViewGetParams,
  AgentSessionViewOpenParams,
  AgentSessionViewPatchParams,
  AgentSessionViewUpdateParams
} from '../../../../shared/rpc-contract/structured-agent-session-params'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session-journal-types'
import { AgentSessionViewReplyParams } from '../../../../shared/rpc-contract/agent-session-view-reply-params'
import type {
  AgentSessionViewCloseResult,
  AgentSessionViewGetResult,
  AgentSessionViewReceipt
} from '../../../../shared/rpc-contract/agent-session-view-results'
import type { ViewReplyResult } from '../../../../shared/view-spec/view-interaction-types'
import { AgentSessionViewError } from '../../../native-chat/agent-session-wire/agent-session-view-error'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/structured-agent-session-host'
import { defineMethod, type RpcContext } from '../core'
import { requireChatOwner } from './chat-owner-caller'
import { markMercuryOwnerSend } from './mercury-owner-send-origin'
import {
  requireInstalledStructuredHost,
  structuredCallerFor
} from './structured-agent-session-gate'
import { recordPersonsHomeInstruction } from './structured-agent-session-send-compatibility'

/** The caller's own session on a host that can write to it; anything else is `session-refused`. */
async function callerSessionHost(
  ctx: RpcContext,
  sessionId: string
): Promise<StructuredAgentSessionHost> {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  if (ctx.orchestrationCaller?.sessionId !== sessionId) {
    throw new AgentSessionViewError(
      'session-refused',
      'quirky view acts only on the chat it runs in. No view was changed.'
    )
  }
  if (host.sessionAgent(sessionId) === null) {
    throw new AgentSessionViewError('session-refused', `Chat ${sessionId} is not on this host.`)
  }
  return host
}

export const STRUCTURED_AGENT_SESSION_VIEW_METHODS = [
  defineMethod({
    name: 'agentSession.view.open',
    permission: 'workspace',
    params: AgentSessionViewOpenParams,
    handler: async (params, ctx): Promise<AgentSessionViewReceipt> =>
      (await callerSessionHost(ctx, params.envelope.sessionId)).views.open(params)
  }),
  defineMethod({
    name: 'agentSession.view.update',
    permission: 'workspace',
    params: AgentSessionViewUpdateParams,
    handler: async (params, ctx): Promise<AgentSessionViewReceipt> =>
      (await callerSessionHost(ctx, params.envelope.sessionId)).views.update(params)
  }),
  defineMethod({
    name: 'agentSession.view.patch',
    permission: 'workspace',
    params: AgentSessionViewPatchParams,
    handler: async (params, ctx): Promise<AgentSessionViewReceipt> =>
      (await callerSessionHost(ctx, params.envelope.sessionId)).views.patch(params)
  }),
  defineMethod({
    name: 'agentSession.view.close',
    permission: 'workspace',
    params: AgentSessionViewCloseParams,
    handler: async (params, ctx): Promise<AgentSessionViewCloseResult> => {
      const host = await callerSessionHost(ctx, params.envelope.sessionId)
      return { ok: true, ...(await host.views.close(params)) }
    }
  }),
  defineMethod({
    name: 'agentSession.view.reply',
    permission: 'workspace',
    params: AgentSessionViewReplyParams,
    handler: async (params, ctx): Promise<ViewReplyResult> => {
      const { sessionId, clientOperationId: messageId } = params.envelope
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      requireChatOwner(ctx)
      let message: AgentJournalMessageItem | undefined
      const result = await host.replyToView(structuredCallerFor(ctx), {
        ...params,
        accepting: (body) => {
          message = body
          markMercuryOwnerSend(ctx, { sessionId, messageId, body })
        }
      })
      if (result.ok && !result.replayed && message) {
        recordPersonsHomeInstruction(ctx, sessionId, message)
      }
      return result
    }
  }),
  defineMethod({
    name: 'agentSession.view.get',
    permission: 'workspace',
    params: AgentSessionViewGetParams,
    handler: async (params, ctx): Promise<AgentSessionViewGetResult> =>
      (await callerSessionHost(ctx, params.sessionId)).views.read(params.sessionId, params.viewId)
  })
]
