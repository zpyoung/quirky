import { z } from 'zod'

export const AGENT_WAIT_DEFAULT_MS = 60_000
export const AGENT_WAIT_MAX_MS = 600_000

const terminalPrompt = z.object({
  requestId: z.string(),
  stages: z.array(z.enum(['input_accepted', 'turn_started'])),
  provider: z.enum(['antigravity', 'claude', 'codex', 'omp', 'unsupported', 'old-host']),
  observation: z.enum(['supported', 'unsupported', 'incarnation_replaced', 'permission']),
  processIncarnation: z.string(),
  generation: z.number(),
  baselineWorkingSequence: z.number(),
  baselineExplicitWorkingStartedAt: z.number().nullable().optional(),
  baselinePermissionSequence: z.number().optional()
})

const receiptIdentity = z.object({
  v: z.literal(1),
  quirkySessionId: z.string(),
  requestId: z.string()
})

const chatReceipt = receiptIdentity.extend({
  kind: z.literal('chat'),
  delivery: z.enum(['admitted_queued', 'admitted_submitted']),
  chat: z.object({
    sessionId: z.string(),
    epoch: z.string(),
    operationId: z.string(),
    fingerprint: z.string()
  })
})

export const AgentChatSendCheckpointSchema = chatReceipt.omit({ delivery: true }).extend({
  worktreeId: z.string(),
  fence: z.number().int().nonnegative()
})

const terminalReceipt = receiptIdentity.extend({
  kind: z.literal('terminal'),
  delivery: z.literal('admitted_submitted'),
  terminal: z.object({
    handle: z.string(),
    prompt: terminalPrompt,
    idleObserved: z.literal(true).optional()
  })
})

export const AgentSendResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('accepted'),
    receipt: z.discriminatedUnion('kind', [chatReceipt, terminalReceipt])
  }),
  z.object({ status: z.literal('refused'), code: z.string(), message: z.string() })
])

export type AgentSendResult = z.infer<typeof AgentSendResultSchema>
export type ChatAgentSendReceipt = z.infer<typeof chatReceipt>
export type TerminalAgentSendReceipt = z.infer<typeof terminalReceipt>
export type AgentWaitVerdict =
  | { status: 'done'; turn: 'own' | 'shared'; outcome: 'success' | 'failure' | 'cancellation' }
  | { status: 'done'; outcome: 'idle' }
  | {
      status: 'timed_out'
      stage: 'queued' | 'submitted' | 'turn_running'
      blockedOn?: 'permission' | 'question' | 'input'
    }
  | { status: 'unproven' | 'fenced'; reason: string }
  | { status: 'refused'; reason: string; message?: string }

export type AgentWaitResult = { requestId: string; quirkySessionId?: string } & AgentWaitVerdict
