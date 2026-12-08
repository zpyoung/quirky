// `agentMention.*`: handles one agent pings another by, and the ping itself. The caller of `send` is
// resolved at the dispatch entry (`SESSION_CALLER_ONLY_METHODS`): a CLI in a chat sends as that
// chat's agent, one naming `fromTerminal` as that terminal's agent, and a client naming only
// `fromSessionId` as the person at that chat.

import {
  AgentMentionListParams,
  AgentMentionRenameParams,
  AgentMentionSendParams
} from '../../../../shared/rpc-contract/agent-mention-params'
import { AGENT_MENTION_ERROR_CODES } from '../../../../shared/agent-mention-types'
import type {
  AgentMentionListResult,
  AgentMentionRenameResult,
  AgentMentionSendResult
} from '../../../../shared/agent-mention-types'
import { AgentMentionError } from '../../agent-mentions/agent-mention-error'
import type { AgentMentionSender } from '../../agent-mentions/agent-mention-service'
import { agentMentionServiceFor } from '../../agent-mentions/agent-mention-runtime'
import { defineMethod, type RpcContext } from '../core'
import { ensureStructuredHostInstalled } from './structured-agent-session-gate'

function senderOf(
  ctx: RpcContext,
  params: { fromSessionId?: string; fromTerminal?: string }
): AgentMentionSender {
  if (ctx.orchestrationCaller) {
    return { kind: 'agent-session', sessionId: ctx.orchestrationCaller.sessionId }
  }
  if (params.fromTerminal) {
    return { kind: 'agent-terminal', terminalHandle: params.fromTerminal }
  }
  if (params.fromSessionId) {
    return { kind: 'user', sessionId: params.fromSessionId }
  }
  throw new AgentMentionError(
    AGENT_MENTION_ERROR_CODES.senderUnknown,
    'A ping needs a sender: run it from an agent chat or terminal, or name the chat it is sent from.'
  )
}

export const AGENT_MENTION_METHODS = [
  defineMethod({
    name: 'agentMention.list',
    permission: 'workspace',
    params: AgentMentionListParams,
    handler: async (params, ctx): Promise<AgentMentionListResult> => {
      await ensureStructuredHostInstalled(ctx)
      return agentMentionServiceFor(ctx.runtime).list(params)
    }
  }),
  defineMethod({
    name: 'agentMention.rename',
    permission: 'workspace',
    params: AgentMentionRenameParams,
    handler: async (params, ctx): Promise<AgentMentionRenameResult> => {
      await ensureStructuredHostInstalled(ctx)
      return agentMentionServiceFor(ctx.runtime).rename(params)
    }
  }),
  defineMethod({
    name: 'agentMention.send',
    permission: 'workspace',
    params: AgentMentionSendParams,
    handler: async (params, ctx): Promise<AgentMentionSendResult> => {
      await ensureStructuredHostInstalled(ctx)
      return agentMentionServiceFor(ctx.runtime).send({
        sender: senderOf(ctx, params),
        to: params.to,
        text: params.text,
        ...(params.replyTo ? { replyTo: params.replyTo } : {}),
        ...(params.pingId ? { pingId: params.pingId } : {})
      })
    }
  })
]
