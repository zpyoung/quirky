import { z } from 'zod'
import { AGENT_WAIT_MAX_MS } from '../agent-send-wait-contract'
import { isOrchestrationRetryRequestId } from '../orchestration-retry-request-id'
import { isTerminalAgentSessionId } from '../quirky-session-address'
import { MAX_PROMPT_BYTES } from './structured-agent-session-message-params'

export const AgentSendParams = z.object({
  id: z.string().trim().min(1).max(256),
  text: z
    .string()
    .max(MAX_PROMPT_BYTES)
    .refine((text) => text.trim().length > 0, 'Message is empty'),
  now: z.literal(true).optional(),
  replayOnly: z.literal(true).optional()
})

export const AgentTerminalSessionParams = z.object({
  id: z.string().refine(isTerminalAgentSessionId, 'Pass a terminal agent session ID'),
  read: z
    .object({
      cursor: z.number().int().nonnegative().optional(),
      limit: z.number().int().positive().optional()
    })
    .optional()
})

export const AgentWaitParams = z.object({
  requestId: z
    .string()
    .refine(isOrchestrationRetryRequestId, 'Use the request ID from quirky agent send'),
  timeoutMs: z.number().int().positive().max(AGENT_WAIT_MAX_MS).optional()
})
