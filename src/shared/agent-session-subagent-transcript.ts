/** `agentSession.subscribeSubagentTranscript`: one subagent's messages, streamed to subscribers and
 *  never journaled. */

import { z } from 'zod'
import { AGENT_SESSION_ID_MAX_LENGTH } from './agent-session-wire'

export const AGENT_SESSION_SUBAGENT_TRANSCRIPT_METHOD = 'agentSession.subscribeSubagentTranscript'

/** Why a stream was refused: the wire error's `code`, with the same text as its message. */
export const AGENT_SESSION_SUBAGENT_STREAM_ERROR_CODES = [
  'subagent_stream_limit',
  'subagent_stream_unsupported'
] as const

export const subagentTranscriptParamsSchema = z.strictObject({
  sessionId: z.string().min(1).max(AGENT_SESSION_ID_MAX_LENGTH),
  runId: z.string().min(1).max(128)
})

const message = z.object({
  role: z.string().min(1),
  text: z.string(),
  at: z.number().optional().catch(undefined)
})

export const subagentTranscriptFrameSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('entries'), reset: z.boolean(), messages: z.array(message) }),
  z.object({ type: z.literal('streaming'), text: z.string() }),
  z.object({
    type: z.literal('ended'),
    reason: z.enum(['finished', 'session-closed', 'unsupported'])
  })
])

export type SubagentTranscriptParams = z.infer<typeof subagentTranscriptParamsSchema>
export type SubagentTranscriptFrame = z.infer<typeof subagentTranscriptFrameSchema>
