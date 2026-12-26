// `agentSession.freshStartPreview` and `agentSession.freshStart`: go on with a stalled chat's request
// in a new chat. The host decides what the new chat is given; a client only names what it showed.

import { z } from 'zod'
import { FRESH_START_NOTE_LIMIT } from '../fresh-start'
import { Identifier, MutationEnvelope } from './structured-agent-session-params'

export const AGENT_SESSION_FRESH_START_PREVIEW_METHOD = 'agentSession.freshStartPreview' as const
export const AGENT_SESSION_FRESH_START_METHOD = 'agentSession.freshStart' as const

export const AgentSessionFreshStartPreviewParams = z
  .object({ sessionId: Identifier('Invalid session id') })
  .strict()
export type AgentSessionFreshStartPreviewParams = z.infer<
  typeof AgentSessionFreshStartPreviewParams
>

export const AgentSessionFreshStartParams = z
  .object({
    envelope: MutationEnvelope,
    previewId: Identifier('Invalid preview id'),
    /** The person's own first words in the new chat. */
    note: z.string().trim().min(1).max(FRESH_START_NOTE_LIMIT).optional(),
    /** Explicit opt-in: re-send the handoff only with this exact next user message. */
    recoverForClientMessageId: Identifier('Invalid recovery message id').optional()
  })
  .strict()
export type AgentSessionFreshStartParams = z.infer<typeof AgentSessionFreshStartParams>
