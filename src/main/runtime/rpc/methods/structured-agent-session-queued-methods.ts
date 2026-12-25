// The queued-message actions: Send-now, Delete and in-place Edit on one card, and Resume on a
// paused queue. Not gated on agent-session.queued-messages.v1: a host without it still publishes
// the cards it kept unsent. A host older than the queue, or than edit-v1, lacks them.

import { defineMethod } from '../core'
import {
  requireStructuredSessionHost as requireSessionHost,
  requireStructuredCleanupHost,
  structuredCallerFor as callerFor
} from './structured-agent-session-gate'
import {
  QueuedMessageActionParams,
  QueuedMessageUpdateParams,
  QueuedMessageEditHoldParams,
  QueuedMessagesResumeParams
} from './structured-agent-session-schemas'
import {
  QueuedMessageMoveParams,
  QueuedMessagesSendAllParams
} from '../../../../shared/rpc-contract/structured-agent-session-params'
import { readsQueuedImageCards } from './structured-agent-session-queued-image-capability'
import { markMercuryOwnerSend } from './mercury-owner-send-origin'
import { notePiDurableMessageWriter } from './pi-durable-person-message'

export const STRUCTURED_AGENT_SESSION_QUEUED_METHODS = [
  defineMethod({
    name: 'agentSession.queuedMessageUpdate',
    permission: 'workspace',
    params: QueuedMessageUpdateParams,
    handler: async (params, ctx) => {
      const host = requireSessionHost(ctx, params.envelope.sessionId)
      // the edited text is yours, so the card runs as your turn; a failed edit leaves this mark
      // on text the card doesn't carry, where nothing can claim it
      markMercuryOwnerSend(ctx, {
        sessionId: params.envelope.sessionId,
        messageId: params.messageId,
        body: { blocks: [{ type: 'text', text: params.text }] }
      })
      notePiDurableMessageWriter(ctx, params.envelope.sessionId, params.messageId)
      return host.queuedMessageUpdate(callerFor(ctx), {
        ...params,
        queuedImageCards: readsQueuedImageCards(ctx)
      })
    }
  }),
  defineMethod({
    name: 'agentSession.queuedMessageEditHold',
    permission: 'workspace',
    params: QueuedMessageEditHoldParams,
    handler: async (params, ctx) => {
      // Releasing a lease is cleanup: no admission condition may strand it until its deadline.
      const host =
        params.action === 'release'
          ? requireStructuredCleanupHost(ctx)
          : requireSessionHost(ctx, params.sessionId)
      return host.queuedMessageEditHold(callerFor(ctx), params)
    }
  }),
  defineMethod({
    name: 'agentSession.queuedMessageSend',
    permission: 'workspace',
    params: QueuedMessageActionParams,
    // the card goes out under the mark it was queued or last edited with, never a new one
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessageSend(callerFor(ctx), params)
  }),
  defineMethod({
    name: 'agentSession.queuedMessageDelete',
    permission: 'workspace',
    params: QueuedMessageActionParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessageDelete(callerFor(ctx), params)
  }),
  defineMethod({
    name: 'agentSession.queuedMessageMove',
    permission: 'workspace',
    params: QueuedMessageMoveParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessageMove({
        sessionId: params.envelope.sessionId,
        messageId: params.messageId,
        toIndex: params.toIndex,
        ...(params.expectedRevision === undefined
          ? {}
          : { expectedRevision: params.expectedRevision })
      })
  }),
  defineMethod({
    name: 'agentSession.queuedMessagesSendAll',
    permission: 'workspace',
    params: QueuedMessagesSendAllParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessagesSendAll(
        callerFor(ctx),
        params
      )
  }),
  defineMethod({
    name: 'agentSession.queuedMessagesResume',
    permission: 'workspace',
    params: QueuedMessagesResumeParams,
    handler: async (params, ctx) =>
      requireSessionHost(ctx, params.envelope.sessionId).queuedMessagesResume(
        callerFor(ctx),
        params
      )
  })
]
