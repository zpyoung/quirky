// `agentSession.subscribeSubagentTranscript`: one subagent's messages for as long as the stream is
// open. `agentSession.unsubscribe` with the request's id ends it, as it does a chat stream.

import {
  AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHOD,
  type SubagentTranscriptFrame
} from '../../../../shared/agent-session-subagent-transcript'
import { SubagentTranscriptParams } from '../../../../shared/rpc-contract/subagent-transcript-params'
import { defineStreamingMethod } from '../core'
import { requireInstalledStructuredHost } from './structured-agent-session-gate'
import { bindStructuredAgentSessionStream } from './structured-agent-session-status-stream'
import { structuredAgentSessionSubscriptionBase } from './structured-agent-session-subscription-id'

export const STRUCTURED_AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHODS = [
  defineStreamingMethod({
    name: AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHOD,
    permission: 'workspace',
    params: SubagentTranscriptParams,
    handler: async ({ sessionId, runId }, ctx, emit) => {
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const subscriptionId = `${structuredAgentSessionSubscriptionBase(ctx, sessionId)}:${ctx.requestId ?? `subagent:${runId}`}`
      let dispose = (): void => {}
      const stream = bindStructuredAgentSessionStream(ctx, subscriptionId, () => dispose())
      if (stream.isClosed()) {
        return
      }
      try {
        dispose = await host.subscribeSubagentTranscript({
          sessionId,
          runId,
          onFrame: (frame: SubagentTranscriptFrame) => emit(frame)
        })
      } catch (error) {
        ctx.runtime.cleanupSubscription(subscriptionId)
        throw error
      }
      if (stream.isClosed()) {
        dispose()
      }
    }
  })
] as const
