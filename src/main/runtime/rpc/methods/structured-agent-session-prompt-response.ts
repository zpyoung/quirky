// Answers to an agent's approvals and questions, and its options.
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  agentChatPermissionModes
} from '../../../../shared/agent-chat-permission-mode'
import { assertRpcLaunchPermissionMode } from '../agent-launch-permission-admission'
import { defineMethod } from '../core'
import {
  requireStructuredSessionHost as requireSessionHost,
  structuredCallerFor as callerFor
} from './structured-agent-session-gate'
import {
  RespondParams,
  RespondToQuestionParams,
  SetOptionParams
} from './structured-agent-session-schemas'

export const STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS = [
  defineMethod({
    name: 'agentSession.respondToApproval',
    permission: 'workspace',
    params: RespondParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).respondToPrompt(callerFor(ctx), {
        ...params,
        kind: 'approval',
        ...(ctx.clientKind === 'mobile' ? { singleUseApproval: true as const } : {})
      })
  }),
  defineMethod({
    name: 'agentSession.respondToQuestion',
    permission: 'workspace',
    params: RespondToQuestionParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).respondToPrompt(callerFor(ctx), {
        ...params,
        kind: 'question'
      })
  }),
  defineMethod({
    name: 'agentSession.setOption',
    permission: 'workspace',
    params: SetOptionParams,
    handler: async (params, ctx) => {
      const { sessionId } = params.envelope
      const host = requireSessionHost(ctx, sessionId)
      if (params.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID && params.value === 'full-access') {
        const agent = host.deps.store.getRecord(sessionId)?.provider
        if (agent && agentChatPermissionModes(agent)?.localExplicitFullAccess) {
          assertRpcLaunchPermissionMode(ctx, params.value)
        }
      }
      return host.setOption(callerFor(ctx), params)
    }
  })
]
